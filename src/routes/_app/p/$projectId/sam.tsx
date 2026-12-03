import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { SamChat } from "@/client/features/sam/SamChat";
import { getSamSwitch } from "@/serverFunctions/samAccess";

const samSearchSchema = z.object({
  // Active session id. Omitted until a session is selected/created.
  s: z.string().optional(),
});

export const Route = createFileRoute("/_app/p/$projectId/sam")({
  validateSearch: samSearchSchema,
  beforeLoad: async ({ params }) => {
    const { on } = await getSamSwitch({ data: params });
    if (!on) throw redirect({ to: "/p/$projectId", params });
  },
  component: SamRoute,
});

function SamRoute() {
  const { projectId } = Route.useParams();
  const { s } = Route.useSearch();
  return <SamChat projectId={projectId} activeSessionId={s} />;
}
