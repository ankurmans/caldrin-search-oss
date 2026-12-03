import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP } from "better-auth/plugins/email-otp";
import { expect, it, vi } from "vitest";
import * as schema from "@/db/better-auth-schema";
import { createAiVisibilityTestDb } from "@/server/features/ai-visibility/aiVisibilityTestDb";
import {
  SIGN_IN_CODE_TTL_SECONDS,
  createSignInCode,
} from "@/server/auth/sign-in-code";

async function setup(
  database: ReturnType<typeof memoryAdapter> = memoryAdapter({
    user: [],
    session: [],
    account: [],
    verification: [],
  }),
) {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret-1",
    database,
    plugins: [
      emailOTP({
        expiresIn: SIGN_IN_CODE_TTL_SECONDS,
        async sendVerificationOTP() {},
      }),
    ],
  });
  return { auth, ctx: { context: await auth.$context } };
}

it("lets the emailed code sign a person in, once", async () => {
  const { auth, ctx } = await setup();
  const code = await createSignInCode(ctx, "Person@Example.com");
  expect(code).toMatch(/^\d{6}$/);

  const result = await auth.api.signInEmailOTP({
    body: { email: "person@example.com", otp: code ?? "" },
  });
  expect(result.user.email).toBe("person@example.com");

  await expect(
    auth.api.signInEmailOTP({
      body: { email: "person@example.com", otp: code ?? "" },
    }),
  ).rejects.toThrow();
});

it("kills the code after three wrong guesses", async () => {
  const { auth, ctx } = await setup();
  const code = await createSignInCode(ctx, "person@example.com");
  const wrong = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 3; i++) {
    await expect(
      auth.api.signInEmailOTP({
        body: { email: "person@example.com", otp: wrong },
      }),
    ).rejects.toThrow();
  }
  await expect(
    auth.api.signInEmailOTP({
      body: { email: "person@example.com", otp: code ?? "" },
    }),
  ).rejects.toThrow();
});

// Real SQL: the budget relies on the primary key refusing a second claim.
it("stops issuing codes after five in an hour, so no further guesses open up", async () => {
  const { db } = await createAiVisibilityTestDb();
  const { auth, ctx } = await setup(
    drizzleAdapter(db, { provider: "sqlite", schema }),
  );
  const guess = (otp: string) =>
    auth.api.signInEmailOTP({ body: { email: "person@example.com", otp } });

  const issued = await Promise.all(
    Array.from({ length: 8 }, () =>
      createSignInCode(ctx, "person@example.com"),
    ),
  );
  expect(issued.filter(Boolean)).toHaveLength(5);

  const wrong = issued.includes("000000") ? "111111" : "000000";
  for (let i = 0; i < 3; i++) await expect(guess(wrong)).rejects.toThrow();
  expect(await createSignInCode(ctx, "Person@Example.com")).toBeNull();
  await expect(guess(wrong)).rejects.toThrow();
  expect(await createSignInCode(ctx, "other@example.com")).not.toBeNull();

  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61 * 60 * 1000 });
  try {
    expect(await createSignInCode(ctx, "person@example.com")).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
