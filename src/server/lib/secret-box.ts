import { env } from "cloudflare:workers";

// AES-GCM for secrets stored in the database.
//
// With SECRETS_ENCRYPTION_KEY set, a value is stored as
// "v2.<key id>.<iv>.<cipher>" and can move to a new key: the old one stays in
// SECRETS_ENCRYPTION_KEY_PREVIOUS until the scheduled job has re-sealed every
// value. Without it, and for values saved before it existed, the key comes from
// BETTER_AUTH_SECRET and the value is "<iv>.<cipher>".
//
// A new sealed column must also be listed in resealStoredSecrets.ts.
const encoder = new TextEncoder();
const MIN_KEY_LENGTH = 32;

function ownKey(
  name: "SECRETS_ENCRYPTION_KEY" | "SECRETS_ENCRYPTION_KEY_PREVIOUS",
) {
  const secret = env[name]?.trim();
  if (!secret) return null;
  if (secret.length < MIN_KEY_LENGTH)
    throw new Error(`${name} must be at least ${MIN_KEY_LENGTH} characters`);
  return secret;
}

async function keyId(secret: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`caldrin-secret-key-id:${secret}`),
  );
  return Array.from(new Uint8Array(digest, 0, 8), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function deriveKey(secret: string, version: "v1" | "v2") {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("caldrin-workspace-credentials"),
      info: encoder.encode(version),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function toBase64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

/** What every value sealed with today's key starts with, or null without one. */
export async function currentSealPrefix(): Promise<string | null> {
  const secret = ownKey("SECRETS_ENCRYPTION_KEY");
  return secret ? `v2.${await keyId(secret)}.` : null;
}

export async function sealSecret(plaintext: string): Promise<string> {
  const own = ownKey("SECRETS_ENCRYPTION_KEY");
  const secret = own ?? env.BETTER_AUTH_SECRET?.trim();
  if (!secret)
    throw new Error("SECRETS_ENCRYPTION_KEY or BETTER_AUTH_SECRET is required");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await deriveKey(secret, own ? "v2" : "v1"),
      encoder.encode(plaintext),
    ),
  );
  const body = `${toBase64(iv)}.${toBase64(cipher)}`;
  return own ? `v2.${await keyId(own)}.${body}` : body;
}

/** The secret a stored value was sealed with, if this deployment still has it. */
async function openingKey(parts: string[]) {
  if (parts[0] !== "v2") {
    const secret = env.BETTER_AUTH_SECRET?.trim();
    return secret && parts.length === 2
      ? { secret, version: "v1" as const, body: parts }
      : null;
  }
  for (const name of [
    "SECRETS_ENCRYPTION_KEY",
    "SECRETS_ENCRYPTION_KEY_PREVIOUS",
  ] as const) {
    const secret = ownKey(name);
    if (secret && (await keyId(secret)) === parts[1])
      return { secret, version: "v2" as const, body: parts.slice(2) };
  }
  return null;
}

export async function openSecret(sealed: string): Promise<string | null> {
  const found = await openingKey(sealed.split("."));
  if (!found) return null;
  const [iv, cipher] = found.body;
  if (!iv || !cipher) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(iv) },
      await deriveKey(found.secret, found.version),
      fromBase64(cipher),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
