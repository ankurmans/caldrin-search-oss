import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { expect, it, vi } from "vitest";

// Real in-memory SQLite: what matters is which stored rows still open.

const env = vi.hoisted(
  (): Record<string, string | undefined> => ({
    DATABASE_PROVIDER: "d1",
    BETTER_AUTH_SECRET: "a".repeat(32),
  }),
);
vi.mock("cloudflare:workers", () => ({ env }));

const columns = [
  ["workspace_credentials", "api_key_encrypted"],
  ["ai_crawler_cloudflare", "sealed_token"],
  ["attribution_connectors", "sealed_secret"],
  ["shopify_connections", "sealed_access_token"],
  ["shopify_connections", "sealed_refresh_token"],
  ["alert_destinations", "slack_webhook_sealed"],
] as const;

it("moves every stored secret to a new key without anyone re-entering it", async () => {
  const client = createClient({ url: "file::memory:" });
  const testDb = drizzle(client);
  // testDb only exists at runtime, so the modules under test load after these.
  vi.doMock("@/db", () => ({ db: testDb }));
  vi.doMock("@/db/d1/client", () => ({ d1Db: testDb }));
  vi.doMock("@/db/pg/client", () => ({ pgDb: null }));
  const { openSecret, sealSecret } = await import("./secret-box");
  const { resealStoredSecrets } = await import("./resealStoredSecrets");

  await client.executeMultiple(`
    CREATE TABLE workspace_credentials (api_key_encrypted TEXT);
    CREATE TABLE ai_crawler_cloudflare (sealed_token TEXT);
    CREATE TABLE attribution_connectors (sealed_secret TEXT);
    CREATE TABLE shopify_connections (sealed_access_token TEXT, sealed_refresh_token TEXT);
    CREATE TABLE alert_destinations (slack_webhook_sealed TEXT);
  `);
  const saved = await sealSecret("provider-key");
  for (const [table, column] of columns)
    await client.execute({
      sql: `INSERT INTO ${table} (${column}) VALUES (?)`,
      args: [saved],
    });
  const stored = async () =>
    Promise.all(
      columns.map(async ([table, column]) => {
        const { rows } = await client.execute(
          `SELECT ${column} AS sealed FROM ${table} WHERE ${column} IS NOT NULL`,
        );
        const sealed = rows[0]?.sealed;
        return typeof sealed === "string" ? openSecret(sealed) : null;
      }),
    );
  const allOpen = columns.map(() => "provider-key");

  // First key of its own: values from the sign-in secret move over to it.
  env.SECRETS_ENCRYPTION_KEY = "b".repeat(32);
  await resealStoredSecrets();
  env.BETTER_AUTH_SECRET = "changed".repeat(5);
  expect(await stored()).toEqual(allOpen);

  // Replacing that key: once re-sealed, the old one is no longer needed.
  env.SECRETS_ENCRYPTION_KEY_PREVIOUS = env.SECRETS_ENCRYPTION_KEY;
  env.SECRETS_ENCRYPTION_KEY = "c".repeat(32);
  expect(await stored()).toEqual(allOpen);
  await resealStoredSecrets();
  delete env.SECRETS_ENCRYPTION_KEY_PREVIOUS;
  expect(await stored()).toEqual(allOpen);
  client.close();
});
