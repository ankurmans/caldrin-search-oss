export const SIGN_IN_CODE_TTL_SECONDS = 60 * 10;
const CODES_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

// The emailed code is a second way to finish the same sign-in as the link, for
// when the mail is opened on another device or a scanner has already used the
// link. It is stored the way Better Auth's email-OTP plugin reads it
// (identifier "sign-in-otp-<email>", value "<code>:<failed attempts>"), which
// allows three wrong guesses before the code is dead. An address gets a limited
// number of codes an hour, or asking again would restore the guesses for ever;
// past that this returns null and the current code, if any, is left as it is.
export async function createSignInCode(
  ctx: {
    context: {
      internalAdapter: CodeBudgetStore & {
        deleteVerificationByIdentifier(identifier: string): Promise<unknown>;
        createVerificationValue(value: VerificationRow): Promise<unknown>;
      };
    };
  },
  email: string,
): Promise<string | null> {
  const address = email.toLowerCase();
  if (!(await claimCodeSlot(ctx.context.internalAdapter, address))) return null;
  const digits = crypto.getRandomValues(new Uint32Array(6));
  const code = Array.from(digits, (n) => n % 10).join("");
  const identifier = `sign-in-otp-${address}`;
  await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
  await ctx.context.internalAdapter.createVerificationValue({
    identifier,
    value: `${code}:0`,
    expiresAt: new Date(Date.now() + SIGN_IN_CODE_TTL_SECONDS * 1000),
  });
  return code;
}

type VerificationRow = { identifier: string; value: string; expiresAt: Date };

type CodeBudgetStore = {
  findVerificationValue(identifier: string): Promise<unknown>;
  reserveVerificationValue(value: VerificationRow): Promise<boolean>;
};

// Each address has a fixed set of slots, each held for an hour. Reserving one
// is atomic on the row's primary key, so concurrent requests cannot share it.
async function claimCodeSlot(store: CodeBudgetStore, address: string) {
  const slotName = (slot: number) => `sign-in-code-slot-${slot}-${address}`;
  // Reading a verification row also deletes expired ones, which frees slots.
  await store.findVerificationValue(slotName(0));
  for (let slot = 0; slot < CODES_PER_HOUR; slot++) {
    const claimed = await store.reserveVerificationValue({
      identifier: slotName(slot),
      value: "issued",
      expiresAt: new Date(Date.now() + HOUR_MS),
    });
    if (claimed) return true;
  }
  return false;
}
