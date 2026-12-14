import { Meta, StoryObj } from "@storybook/nextjs";
import { fn, mocked } from "storybook/test";
import { useRevokeAgent, useTeamAgents } from "api/agents";
import { useProjectById } from "api/projects";
import { useTeamMembers } from "api/teams";
import { AgentResponse } from "generatedApi";
import { TeamAgentsPage } from "../../pages/t/[team]/settings/agents";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

const agents: AgentResponse[] = [
  {
    registrationId: "agent_reg_01",
    name: "Gandalf",
    memberId: 1,
    createTime: now - 2 * DAY,
    projectId: 101,
  },
  {
    registrationId: "agent_reg_02",
    name: "Radagast",
    memberId: 2,
    createTime: now - 9 * DAY,
    projectId: 102,
  },
  {
    registrationId: "agent_reg_03",
    name: "Saruman",
    memberId: 1,
    createTime: now - 30 * DAY,
    projectId: null,
  },
];

const projects: Record<number, { name: string; slug: string }> = {
  101: { name: "Bag End", slug: "bag-end" },
  102: { name: "Rhosgobel", slug: "rhosgobel" },
};

const members = [
  {
    id: 1,
    name: "Frodo Baggins",
    email: "frodo@fellowship.example",
    role: "admin",
  },
  {
    id: 2,
    name: "Samwise Gamgee",
    email: "sam@fellowship.example",
    role: "developer",
  },
] as NonNullable<ReturnType<typeof useTeamMembers>>;

const meta = {
  component: TeamAgentsPage,
  parameters: { layout: "fullscreen" },
  beforeEach: () => {
    mocked(useTeamAgents).mockReturnValue(agents);
    mocked(useRevokeAgent).mockReturnValue(fn());
  },
  // The docs page decorator mocks team members and projects as it renders, so
  // these mocks go after it.
  render: () => {
    mocked(useTeamMembers).mockReturnValue(members);
    mocked(useProjectById).mockImplementation((projectId) => ({
      project:
        projectId !== undefined && projects[projectId]
          ? ({ id: projectId, ...projects[projectId] } as ReturnType<
              typeof useProjectById
            >["project"])
          : undefined,
      isLoading: false,
      error: undefined,
    }));
    return <TeamAgentsPage />;
  },
} satisfies Meta<typeof TeamAgentsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  beforeEach: () => {
    mocked(useTeamAgents).mockReturnValue([]);
  },
};
