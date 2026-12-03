import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP } from "better-auth/plugins/email-otp";
import { expect, it } from "vitest";
import { createBaseAuthConfig } from "./auth-config";

const auth = betterAuth({
  ...createBaseAuthConfig(),
  baseURL: "http://localhost",
  secret: "x".repeat(32),
  database: memoryAdapter({}),
});

const get = (path: string) =>
  auth.handler(new Request(`http://localhost/api/auth${path}`));

it("hides the routes that list invitations and their ids", async () => {
  for (const path of [
    "/organization/get-full-organization",
    "/organization/list-invitations",
    "/organization/list-user-invitations",
  ]) {
    expect((await get(path)).status, path).toBe(404);
  }
  // An unauthenticated request to a route that stays on is refused, not missing.
  expect((await get("/organization/list-members")).status).not.toBe(404);
});

it("only lets an emailed code sign in, never be requested", async () => {
  const base = createBaseAuthConfig();
  const store = { user: [], session: [], account: [], verification: [] };
  const otpAuth = betterAuth({
    ...base,
    plugins: [...base.plugins, emailOTP({ async sendVerificationOTP() {} })],
    baseURL: "http://localhost",
    secret: "x".repeat(32),
    database: memoryAdapter(store),
  });
  const post = (path: string) =>
    otpAuth.handler(
      new Request(`http://localhost/api/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({
          email: "person@example.test",
          type: "sign-in",
          otp: "000000",
        }),
      }),
    );

  for (const path of [
    "/email-otp/send-verification-otp",
    "/email-otp/check-verification-otp",
    "/email-otp/verify-email",
    "/email-otp/request-password-reset",
    "/forget-password/email-otp",
    "/email-otp/reset-password",
    "/email-otp/request-email-change",
    "/email-otp/change-email",
  ]) {
    expect((await post(path)).status, path).toBe(404);
  }
  expect(store.verification).toEqual([]);
  expect((await post("/sign-in/email-otp")).status).not.toBe(404);
});
