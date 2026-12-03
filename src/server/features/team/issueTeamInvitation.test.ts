import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { expect, it, vi } from "vitest";
import { createBaseAuthConfig } from "@/lib/auth-config";
import { issueTeamInvitation } from "./issueTeamInvitation";

const state = vi.hoisted(() => ({
  createInvitation: vi.fn(),
  cancelInvitation: vi.fn(),
  headers: vi.fn<() => Headers>(),
  saveProjects: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://search.example.test", { headers: state.headers() }),
}));
vi.mock("@/lib/auth", () => ({
  getAuth: () => ({
    api: {
      createInvitation: state.createInvitation,
      cancelInvitation: state.cancelInvitation,
    },
  }),
  getBaseUrl: () => "https://search.example.test",
}));
vi.mock("@/server/auth/invitation-send-limit", () => ({
  consumeInvitationSendBudget: async () => undefined,
}));
vi.mock("@/server/auth/project-access", () => ({
  setInvitationProjects: state.saveProjects,
}));
vi.mock("@/server/features/audit-log/services/AuditLogService", () => ({
  AuditLogService: { recordUser: async () => undefined },
}));
vi.mock("@/server/features/billing/platformAccess", () => ({
  requirePlatformSeat: async () => undefined,
}));

const actor = {
  userId: "owner",
  userEmail: "owner@example.test",
  organizationId: "workspace",
  role: "owner",
};
const email = "member@example.test";

// The real organization plugin: its resend only extends the earlier invitation.
it("replaces a pending invitation sent again with a different role", async () => {
  const { api } = betterAuth({
    baseURL: "https://search.example.test",
    secret: "test-secret-test-secret-test-secret-1",
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
      organization: [],
      member: [],
      invitation: [],
    }),
    ...createBaseAuthConfig(),
  });
  const signUp = async (address: string) => {
    const { headers, response } = await api.signUpEmail({
      body: { email: address, name: address, password: "password-password" },
      returnHeaders: true,
    });
    const cookie = headers.get("set-cookie")?.split(";")[0] ?? "";
    return { id: response.user.id, headers: new Headers({ cookie }) };
  };
  const owner = await signUp(actor.userEmail);
  const workspace = await api.createOrganization({
    body: { name: "Workspace", slug: "workspace", userId: owner.id },
  });
  state.headers.mockReturnValue(owner.headers);
  state.createInvitation.mockImplementation(api.createInvitation);
  state.cancelInvitation.mockImplementation(api.cancelInvitation);
  const invite = (role: "member" | "project_member", projectIds: string[]) =>
    issueTeamInvitation(
      { ...actor, organizationId: workspace.id },
      { email, role, projectIds },
      true,
    );

  const wide = await invite("member", []);
  const narrow = await invite("project_member", ["selected-project"]);
  expect(
    (await invite("project_member", ["selected-project"])).invitationId,
  ).toBe(narrow.invitationId);
  expect(state.saveProjects).toHaveBeenLastCalledWith(
    workspace.id,
    narrow.invitationId,
    ["selected-project"],
  );

  const { headers } = await signUp(email);
  const accept = (invitationId: string) =>
    api.acceptInvitation({ body: { invitationId }, headers });
  await expect(accept(wide.invitationId)).rejects.toThrow();
  expect((await accept(narrow.invitationId))?.member.role).toBe(
    "project_member",
  );
});
