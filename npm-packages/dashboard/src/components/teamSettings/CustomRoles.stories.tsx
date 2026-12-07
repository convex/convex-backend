import { Meta, StoryObj } from "@storybook/nextjs";
import { mocked } from "storybook/test";
import {
  useHasCustomRolePermission,
  useIsCurrentMemberTeamAdmin,
  useListCustomRoles,
} from "api/roles";
import { useTeamEntitlements } from "api/teams";
import { CustomRoles } from "./CustomRoles";

const team = {
  creator: 1,
  id: 1,
  name: "Fellowship",
  slug: "fellowship",
  suspended: false,
  referralCode: "RING123",
  referredBy: null,
};

const meta = {
  component: CustomRoles,
  args: { team },
  parameters: {
    layout: "fullscreen",
    nextjs: {
      router: {
        pathname: "/t/[team]/settings/custom-roles",
        query: { team: "fellowship", role: "1" },
      },
    },
  },
  beforeEach: () => {
    mocked(useHasCustomRolePermission).mockReturnValue(true);
    mocked(useIsCurrentMemberTeamAdmin).mockReturnValue(true);
    mocked(useTeamEntitlements).mockReturnValue({
      customRolesEnabled: true,
    } as ReturnType<typeof useTeamEntitlements>);
    mocked(useListCustomRoles).mockReturnValue({
      data: {
        items: [
          {
            id: 1,
            teamId: 1,
            name: "Rivendell Deployer",
            statements: [
              {
                effect: "allow",
                resource: "project:slug=rivendell:deployment:*",
                actions: ["deployment:view", "deployment:create"],
              },
              {
                effect: "deny",
                resource: "project:slug=rivendell:deployment:*",
                actions: ["deployment:delete"],
              },
            ],
            createTime: 0,
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      },
    } as unknown as ReturnType<typeof useListCustomRoles>);
  },
  render: (args) => (
    <div className="flex h-screen flex-col p-6">
      <CustomRoles {...args} />
    </div>
  ),
} satisfies Meta<typeof CustomRoles>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EditRole: Story = {};
