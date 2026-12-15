import { Meta, StoryObj } from "@storybook/nextjs";
import { fn, mocked, screen, userEvent } from "storybook/test";
import { useLinkAgentClaim } from "api/agents";
import { useProfile } from "api/profile";
import { useProjectById } from "api/projects";
import { useTeams } from "api/teams";
import { useWorkOS } from "hooks/useWorkOS";
import type { TeamResponse } from "generatedApi";
import { ClaimAgent, CLAIM_TOKEN_COOKIE } from "./ClaimAgent";

const teams = [
  { id: 1, name: "Fellowship", slug: "fellowship" },
  { id: 2, name: "Rivendell", slug: "rivendell" },
] as TeamResponse[];

const renamedProject = {
  id: 7,
  name: "Hobbiton",
  slug: "hobbiton",
} as ReturnType<typeof useProjectById>["project"];

const meta = {
  component: ClaimAgent,
  parameters: {
    layout: "fullscreen",
    nextjs: { router: { query: { name: "Gandalf" } } },
  },
  beforeEach: () => {
    document.cookie = `${CLAIM_TOKEN_COOKIE}=01CLAIM; Path=/`;
    mocked(useTeams).mockReturnValue({ selectedTeamSlug: "fellowship", teams });
    mocked(useProfile).mockReturnValue({
      id: 1,
      name: "Frodo Baggins",
      email: "frodo@fellowship.example",
    } as ReturnType<typeof useProfile>);
    mocked(useWorkOS).mockReturnValue({
      user: null,
      isAuthenticated: true,
      isLoading: false,
      error: null,
    });
    mocked(useLinkAgentClaim).mockReturnValue(
      fn(async () => ({
        registrationId: "agent_reg_01",
        userCode: "MRDR-9KT4",
        movedProject: { id: 7, name: "Bag End", slug: "bag-end" },
      })) as any,
    );
    mocked(useProjectById).mockImplementation((projectId) => ({
      project: projectId === renamedProject?.id ? renamedProject : undefined,
      isLoading: false,
      error: undefined,
    }));
    return () => {
      document.cookie = `${CLAIM_TOKEN_COOKIE}=; Path=/; Max-Age=0`;
    };
  },
} satisfies Meta<typeof ClaimAgent>;

export default meta;
type Story = StoryObj<typeof meta>;

const claim = async () => {
  await userEvent.click(await screen.findByRole("button", { name: /^Claim/ }));
};

export const Authorize: Story = {};

export const NoSuggestedName: Story = {
  parameters: { nextjs: { router: { query: { name: "" } } } },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(useLinkAgentClaim).mockReturnValue(
      fn(async () => {
        throw new Error(
          "This agent could not be claimed. The claim link may have expired or already been used.",
        );
      }) as any,
    );
  },
  play: async () => {
    await claim();
    await screen.findByText(/could not be claimed/);
  },
};

export const NoGuestProject: Story = {
  beforeEach: () => {
    mocked(useLinkAgentClaim).mockReturnValue(
      fn(async () => {
        throw Object.assign(
          new Error(
            "This agent has no project to claim. Convex only supports claiming agents that built a project before they had an account.",
          ),
          { code: "AgentClaimHasNoGuestProject" },
        );
      }) as any,
    );
  },
  play: async () => {
    await claim();
    await screen.findByText(/no project to claim/);
  },
};

export const UserCode: Story = {
  play: async () => {
    await claim();
    await screen.findByText("MRDR-9KT4");
    await screen.findByRole("link", { name: "Hobbiton" });
  },
};

export const MissingToken: Story = {
  beforeEach: () => {
    document.cookie = `${CLAIM_TOKEN_COOKIE}=; Path=/; Max-Age=0`;
  },
};
