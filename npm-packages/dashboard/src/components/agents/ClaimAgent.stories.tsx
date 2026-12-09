import { Meta, StoryObj } from "@storybook/nextjs";
import { fn, mocked, screen, userEvent } from "storybook/test";
import { useLinkAgentClaim } from "api/agents";
import { useProfile } from "api/profile";
import { useTeams } from "api/teams";
import { useWorkOS } from "hooks/useWorkOS";
import type { TeamResponse } from "generatedApi";
import { ClaimAgent, CLAIM_TOKEN_COOKIE } from "./ClaimAgent";

const teams = [
  { id: 1, name: "Fellowship", slug: "fellowship" },
  { id: 2, name: "Rivendell", slug: "rivendell" },
] as TeamResponse[];

const meta = {
  component: ClaimAgent,
  parameters: { layout: "fullscreen" },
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
        movedProject: null,
      })) as any,
    );
    return () => {
      document.cookie = `${CLAIM_TOKEN_COOKIE}=; Path=/; Max-Age=0`;
    };
  },
} satisfies Meta<typeof ClaimAgent>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Authorize: Story = {};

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
    await userEvent.click(
      await screen.findByRole("button", { name: /Authorize/ }),
    );
    await screen.findByText(/could not be claimed/);
  },
};

export const UserCode: Story = {
  play: async () => {
    await userEvent.click(
      await screen.findByRole("button", { name: /Authorize/ }),
    );
    await screen.findByText("MRDR-9KT4");
  },
};

export const MissingToken: Story = {
  beforeEach: () => {
    document.cookie = `${CLAIM_TOKEN_COOKIE}=; Path=/; Max-Age=0`;
  },
};
