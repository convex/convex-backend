import { useState } from "react";
import { CpuChipIcon } from "@heroicons/react/24/outline";
import { DotsVerticalIcon } from "@radix-ui/react-icons";
import { EmptySection } from "@common/elements/EmptySection";
import { TimestampDistance } from "@common/elements/TimestampDistance";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { LoadingTransition } from "@ui/Loading";
import { Menu, MenuItem } from "@ui/Menu";
import { Sheet } from "@ui/Sheet";
import { cn } from "@ui/cn";
import { useRevokeAgent, useTeamAgents } from "api/agents";
import { useProfile } from "api/profile";
import {
  useHasCustomRolePermission,
  useIsCurrentMemberTeamAdmin,
} from "api/roles";
import { useTeamMembers } from "api/teams";
import { AgentResponse, TeamResponse } from "generatedApi";
import { MEMBER_RESOURCE } from "lib/permissions";

// Table cells reach the sheet's edges, so they carry its inset themselves.
const TABLE_CELL = "px-4 py-3 align-middle";
const TABLE_HEADER_CELL =
  "px-4 py-2 text-left text-sm font-normal text-content-secondary";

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
          An AI agent can do what the member who connected it can do, except
          manage billing, members, access tokens, and SSO.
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
                body="When you ask an AI agent to work on Convex, it gives you a link to connect it. Open that link to choose its team, and it will appear here."
              />
            ) : (
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b">
                    {/* The name column absorbs the slack so the other columns
                        stay packed against the actions menu. */}
                    <th className={cn(TABLE_HEADER_CELL, "w-full")}>Name</th>
                    <th className={TABLE_HEADER_CELL}>Connected by</th>
                    <th className={TABLE_HEADER_CELL}>Connected</th>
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
                          <td
                            className={cn(
                              TABLE_CELL,
                              "whitespace-nowrap text-content-secondary",
                            )}
                          >
                            {member?.name || member?.email || "Unknown member"}
                          </td>
                          <td className={cn(TABLE_CELL, "whitespace-nowrap")}>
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
          dialogBody="This agent loses access to your team, and the deploy keys it created are deleted. A deploy key that is in use can keep working for up to a minute. To use the agent again, you'll need to connect it again."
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
