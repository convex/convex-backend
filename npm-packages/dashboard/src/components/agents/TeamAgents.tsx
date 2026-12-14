import { useState } from "react";
import { CpuChipIcon } from "@heroicons/react/24/outline";
import { DotsVerticalIcon } from "@radix-ui/react-icons";
import { EmptySection } from "@common/elements/EmptySection";
import { TimestampDistance } from "@common/elements/TimestampDistance";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { Link } from "@ui/Link";
import { LoadingTransition } from "@ui/Loading";
import { Menu, MenuItem } from "@ui/Menu";
import { Sheet } from "@ui/Sheet";
import { cn } from "@ui/cn";
import { useRevokeAgent, useTeamAgents } from "api/agents";
import { useProjectById } from "api/projects";
import { useProfile } from "api/profile";
import {
  useHasCustomRolePermission,
  useIsCurrentMemberTeamAdmin,
} from "api/roles";
import { useTeamMembers } from "api/teams";
import { AgentResponse, TeamResponse } from "generatedApi";
import { TeamMemberLink } from "elements/TeamMemberLink";
import { MEMBER_RESOURCE } from "lib/permissions";

// Table cells reach the sheet's edges, so they carry its inset themselves.
const TABLE_CELL = "px-4 py-3 align-middle";
const TABLE_HEADER_CELL =
  "px-4 py-2 text-left text-sm font-normal whitespace-nowrap text-content-secondary";
const DETAIL_COLUMN = "pl-10 whitespace-nowrap";

export function TeamAgents({ team }: { team: TeamResponse }) {
  const agents = useTeamAgents(team.id);
  const members = useTeamMembers(team.id);
  const profile = useProfile();
  const revokeAgent = useRevokeAgent(team.id);
  const [agentToRevoke, setAgentToRevoke] = useState<AgentResponse>();
  // Mirrors the backend: the claiming member may always revoke, as may
  // anyone who can remove team members.
  const isTeamAdmin = useIsCurrentMemberTeamAdmin();
  const canRemoveMembersCustom = useHasCustomRolePermission(
    team.id,
    "member:remove",
    MEMBER_RESOURCE,
    false,
  );
  const canRevokeAny = isTeamAdmin || canRemoveMembersCustom === true;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2>Agents</h2>
        <p className="text-sm text-content-secondary">
          Each agent can only access its project, with the permissions of the
          member who connected it.
        </p>
      </div>
      <Sheet className="overflow-x-auto" padding={false}>
        <LoadingTransition
          loadingProps={{ fullHeight: false, className: "m-3 h-10" }}
        >
          {agents !== undefined &&
            (agents.length === 0 ? (
              <EmptySection
                Icon={CpuChipIcon}
                sheet={false}
                header="No agents connected"
                body="When an AI agent builds a Convex project for you, it shares a link to claim it. Agents you claim for this team show up here."
              />
            ) : (
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b">
                    {/* The name column absorbs the slack so the other columns
                        stay packed against the actions menu. */}
                    <th className={cn(TABLE_HEADER_CELL, "w-full")}>Name</th>
                    <th className={cn(TABLE_HEADER_CELL, DETAIL_COLUMN)}>
                      Project
                    </th>
                    <th className={cn(TABLE_HEADER_CELL, DETAIL_COLUMN)}>
                      Connected by
                    </th>
                    <th className={cn(TABLE_HEADER_CELL, DETAIL_COLUMN)}>
                      Connected
                    </th>
                    <th className={cn(TABLE_HEADER_CELL, "w-0")}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[...agents]
                    .sort((a, b) => b.createTime - a.createTime)
                    .map((agent) => {
                      const member = members?.find(
                        (m) => m.id === agent.memberId,
                      );
                      const canRevoke =
                        canRevokeAny || agent.memberId === profile?.id;
                      return (
                        <tr
                          key={agent.registrationId}
                          className="border-b last:border-b-0"
                        >
                          {/* `max-w-0` lets a long name truncate instead of
                              widening the table. */}
                          <td
                            className={cn(
                              TABLE_CELL,
                              "max-w-0 truncate font-semibold",
                            )}
                          >
                            {agent.name}
                          </td>
                          <td className={cn(TABLE_CELL, DETAIL_COLUMN)}>
                            <AgentProject
                              teamSlug={team.slug}
                              projectId={agent.projectId ?? undefined}
                            />
                          </td>
                          <td className={cn(TABLE_CELL, DETAIL_COLUMN)}>
                            <TeamMemberLink
                              memberId={agent.memberId}
                              name={member?.name || member?.email || ""}
                              isMember={
                                members === undefined || member !== undefined
                              }
                            />
                          </td>
                          <td className={cn(TABLE_CELL, DETAIL_COLUMN)}>
                            <TimestampDistance
                              className="text-sm"
                              date={new Date(agent.createTime)}
                            />
                          </td>
                          <td className={cn(TABLE_CELL, "text-right")}>
                            <Menu
                              placement="bottom-end"
                              buttonProps={{
                                variant: "neutral",
                                size: "xs",
                                icon: <DotsVerticalIcon />,
                                "aria-label": `${agent.name} options`,
                              }}
                            >
                              <MenuItem
                                variant="danger"
                                disabled={!canRevoke}
                                tip={
                                  canRevoke
                                    ? undefined
                                    : "Only the member who connected this agent or a member who can remove team members can revoke it."
                                }
                                action={() => setAgentToRevoke(agent)}
                              >
                                Revoke agent
                              </MenuItem>
                            </Menu>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            ))}
        </LoadingTransition>
      </Sheet>
      {agentToRevoke && (
        <ConfirmationDialog
          dialogTitle={`Revoke ${agentToRevoke.name}`}
          dialogBody={
            <div className="flex flex-col gap-2">
              <p>
                This agent loses access to its project. The project stays in
                your team, and revoking can't be undone.
              </p>
              <p>The deploy keys it created are deleted.</p>
            </div>
          }
          confirmText="Revoke"
          onClose={() => setAgentToRevoke(undefined)}
          onConfirm={async () => {
            await revokeAgent({ registrationId: agentToRevoke.registrationId });
          }}
        />
      )}
    </div>
  );
}

function AgentProject({
  teamSlug,
  projectId,
}: {
  teamSlug: string;
  projectId: number | undefined;
}) {
  const { project } = useProjectById(projectId);
  if (!project) {
    return <span className="text-content-tertiary">—</span>;
  }
  return <Link href={`/t/${teamSlug}/${project.slug}`}>{project.name}</Link>;
}
