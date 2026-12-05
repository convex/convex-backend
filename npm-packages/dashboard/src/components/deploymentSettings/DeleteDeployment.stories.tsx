import { Meta, StoryObj } from "@storybook/nextjs";
import { ConvexProvider } from "convex/react";
import { expect, fn, mocked, screen, userEvent, within } from "storybook/test";
import {
  DeploymentInfo,
  DeploymentInfoContext,
} from "@common/lib/deploymentContext";
import { mockConvexReactClient } from "@common/lib/mockConvexReactClient";
import { mockDeploymentInfo } from "@common/lib/mockDeploymentInfo";
import udfs from "@common/udfs";
import { useDeleteDeployment } from "api/deployments";
import { useCurrentProject } from "api/projects";
import {
  useHasCustomRolePermission,
  useHasProjectAdminPermissions,
} from "api/roles";
import { useCurrentTeam } from "api/teams";
import { flagDefaults, useLaunchDarkly } from "hooks/useLaunchDarkly";
import { DeleteDeployment } from "./DeleteDeployment";

const mockClient = mockConvexReactClient()
  .registerQueryFake(udfs.fileStorageV2.numFiles, () => 12)
  .registerQueryFake(udfs.tableSize.sizeOfAllTables, () => 3456);

const team = {
  id: 2,
  slug: "acme",
  name: "Acme Corp",
  creator: 1,
  suspended: false,
  referralCode: "ACME01",
  referredBy: null,
};

const deploymentInfo = (
  deploymentType: "prod" | "preview",
): DeploymentInfo => ({
  ...mockDeploymentInfo,
  useCurrentDeployment: () => ({
    id: 12,
    name: "musical-otter-456",
    deploymentType,
    kind: "cloud",
    projectId: 7,
    reference: deploymentType === "prod" ? "production" : "preview/fix-login",
    creator: 1,
    createTime: 0,
    region: "aws-us-east-1",
    isDefault: true,
    deploymentUrl: "https://musical-otter-456.convex.cloud",
    class: "s256",
  }),
});

const meta = {
  component: DeleteDeployment,
  parameters: {
    nextjs: {
      router: { query: { team: "acme", project: "my-amazing-app" } },
    },
  },
  beforeEach: () => {
    mocked(useLaunchDarkly).mockReturnValue({
      ...flagDefaults,
      deploymentRecovery: true,
    });
    mocked(useCurrentTeam).mockReturnValue(team);
    mocked(useCurrentProject).mockReturnValue(undefined);
    mocked(useHasProjectAdminPermissions).mockReturnValue(true);
    mocked(useHasCustomRolePermission).mockReturnValue(true);
    mocked(useDeleteDeployment).mockReturnValue(fn());
  },
  render: () => (
    <ConvexProvider client={mockClient}>
      <DeploymentInfoContext.Provider value={deploymentInfo("prod")}>
        <DeleteDeployment />
      </DeploymentInfoContext.Provider>
    </ConvexProvider>
  ),
} satisfies Meta<typeof DeleteDeployment>;

export default meta;
type Story = StoryObj<typeof meta>;

const RECOVERABLE = /can be recovered for 7 days/;
const NOT_RECOVERABLE = "Deleted deployments cannot be recovered.";

const openDialog = async (canvasElement: HTMLElement) => {
  await userEvent.click(
    await within(canvasElement).findByRole("button", {
      name: "Delete Deployment",
    }),
  );
  return within(await screen.findByRole("dialog"));
};

export const Recoverable: Story = {
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText(RECOVERABLE);
    const dialog = await openDialog(canvasElement);
    await dialog.findByText(RECOVERABLE);
  },
};

const expectNotRecoverable: Story["play"] = async ({ canvasElement }) => {
  await within(canvasElement).findByText(/will be permanently deleted/);
  const dialog = await openDialog(canvasElement);
  await dialog.findByText(NOT_RECOVERABLE);
  await expect(dialog.queryByText(RECOVERABLE)).toBeNull();
};

export const FlagOff: Story = {
  beforeEach: () => {
    mocked(useLaunchDarkly).mockReturnValue(flagDefaults);
  },
  play: expectNotRecoverable,
};

export const PreviewDeployment: Story = {
  render: () => (
    <ConvexProvider client={mockClient}>
      <DeploymentInfoContext.Provider value={deploymentInfo("preview")}>
        <DeleteDeployment />
      </DeploymentInfoContext.Provider>
    </ConvexProvider>
  ),
  play: expectNotRecoverable,
};

export const VercelManagedTeam: Story = {
  beforeEach: () => {
    mocked(useCurrentTeam).mockReturnValue({ ...team, managedBy: "vercel" });
  },
  play: expectNotRecoverable,
};
