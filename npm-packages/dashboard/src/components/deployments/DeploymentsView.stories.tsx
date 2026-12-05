import { Meta, StoryObj } from "@storybook/nextjs";
import { expect, fn, mocked, screen, userEvent, within } from "storybook/test";
import type {
  DeletedDeployment,
  PlatformDeploymentResponse,
  ProjectResponse,
} from "@convex-dev/platform/managementApi";
import {
  useDeletedDeployments,
  usePaginatedDeployments,
  useRecoverDeployment,
} from "api/deployments";
import { useProfile } from "api/profile";
import { usePaginatedProjects, useProjectById } from "api/projects";
import {
  useHasCustomRolePermission,
  useHasProjectAdminPermissions,
} from "api/roles";
import { useTeamMembers } from "api/teams";
import { flagDefaults, useLaunchDarkly } from "hooks/useLaunchDarkly";
import { DeploymentsView } from "./DeploymentsView";

const now = Date.now();
const hour = 60 * 60 * 1000;
const day = 24 * hour;

const project: ProjectResponse = {
  id: 7,
  teamId: 2,
  teamSlug: "acme",
  name: "My amazing app",
  slug: "my-amazing-app",
  createTime: now - 90 * day,
  prodDeploymentName: "musical-otter-456",
  devDeploymentName: "happy-capybara-123",
  prodDeploymentReference: "production",
  devDeploymentReference: "dev/nicolas",
  tags: [],
};

const deploymentDefaults = {
  kind: "cloud",
  projectId: project.id,
  region: "aws-us-east-1",
  class: "s256",
  creator: 1,
  isDefault: true,
} as const;

const liveDeployments: PlatformDeploymentResponse[] = [
  {
    ...deploymentDefaults,
    id: 12,
    name: "musical-otter-456",
    deploymentType: "prod",
    reference: "production",
    createTime: now - 90 * day,
    lastDeployTime: now - 2 * hour,
    deploymentUrl: "https://musical-otter-456.convex.cloud",
  },
  {
    ...deploymentDefaults,
    id: 11,
    name: "happy-capybara-123",
    deploymentType: "dev",
    reference: "dev/nicolas",
    createTime: now - 30 * day,
    lastDeployTime: now - 5 * hour,
    deploymentUrl: "https://happy-capybara-123.convex.cloud",
  },
];

const deleted = (
  fields: Pick<
    DeletedDeployment,
    "id" | "name" | "deploymentType" | "reference" | "unrecoverableReason"
  > & { daysAgo: number },
): DeletedDeployment => ({
  isDefault: false,
  creator: 1,
  deletedAt: now - fields.daysAgo * day,
  recoverableUntil: now + (7 - fields.daysAgo) * day,
  ...fields,
});

const deletedDeployments: DeletedDeployment[] = [
  deleted({
    id: 21,
    name: "steady-moose-602",
    deploymentType: "prod",
    reference: "production-eu",
    daysAgo: 0.1,
  }),
  deleted({
    id: 22,
    name: "calm-otter-456",
    deploymentType: "dev",
    reference: "dev/jane",
    daysAgo: 1,
  }),
  deleted({
    id: 23,
    name: "quiet-heron-321",
    deploymentType: "preview",
    reference: "preview/fix-login-redirect",
    unrecoverableReason: "previewDeployment",
    daysAgo: 3,
  }),
  deleted({
    id: 24,
    name: "brave-falcon-219",
    deploymentType: "custom",
    reference: "staging",
    daysAgo: 6,
  }),
];

const mockDeleted = (items: DeletedDeployment[]) =>
  mocked(useDeletedDeployments).mockReturnValue({
    data: { items, pagination: { hasMore: false } },
    hasError: false,
    isLoading: false,
  });

const meta = {
  component: DeploymentsView,
  args: {
    team: {
      id: 2,
      slug: "acme",
      name: "Acme Corp",
      creator: 1,
      suspended: false,
      referralCode: "ACME01",
      referredBy: null,
    },
    projectFilter: project.id,
  },
  parameters: { layout: "padded" },
  beforeEach: () => {
    mocked(useLaunchDarkly).mockReturnValue({
      ...flagDefaults,
      deploymentRecovery: true,
    });
    mocked(useProfile).mockReturnValue({ id: 1, email: "nicolas@acme.dev" });
    mocked(useTeamMembers).mockReturnValue([
      {
        id: 1,
        email: "nicolas@acme.dev",
        name: "Nicolas Ettlin",
        role: "admin",
      },
    ]);
    mocked(usePaginatedProjects).mockReturnValue({
      items: [project],
      pagination: { hasMore: false },
      isLoading: false,
      isLoadingPage: false,
    });
    mocked(useProjectById).mockReturnValue({
      project,
      isLoading: false,
      error: undefined,
    });
    mocked(usePaginatedDeployments).mockReturnValue({
      items: liveDeployments,
      pagination: { hasMore: false },
      isLoading: false,
    });
    mocked(useHasProjectAdminPermissions).mockReturnValue(true);
    mocked(useHasCustomRolePermission).mockReturnValue(true);
    mocked(useRecoverDeployment).mockReturnValue(fn());
    mockDeleted(deletedDeployments);
  },
} satisfies Meta<typeof DeploymentsView>;

export default meta;
type Story = StoryObj<typeof meta>;

const openDisplayMenu = async (canvasElement: HTMLElement) => {
  await userEvent.click(
    await within(canvasElement).findByRole("button", { name: "Display" }),
  );
};

const showRecentlyDeleted = async (canvasElement: HTMLElement) => {
  await openDisplayMenu(canvasElement);
  await userEvent.click(await screen.findByText("Recently deleted"));
  // Close the popover so the list is unobstructed.
  await userEvent.keyboard("{Escape}");
};

// Headless UI keeps focusable, aria-hidden focus sentinels around an open
// popover.
const openPopoverA11y = {
  a11y: {
    config: { rules: [{ id: "aria-hidden-focus", enabled: false }] },
  },
};

// Radix renders a tooltip's text twice: visibly and for screen readers.
const expectTooltip = async (text: string | RegExp) => {
  await expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
};

export const Live: Story = {};

export const DisplayMenu: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await openDisplayMenu(canvasElement);
    await screen.findByText("Recently deleted");
  },
};

export const DisplayMenuRecentlyDeleted: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await openDisplayMenu(canvasElement);
    await userEvent.click(await screen.findByText("Recently deleted"));
    await within(canvasElement).findByText("production-eu");
  },
};

export const RecentlyDeleted: Story = {
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    const canvas = within(canvasElement);
    await canvas.findByText("production-eu");
    await expect(canvas.getByLabelText("Search deployments")).toBeDisabled();
    // The preview deployment is listed but can't be recovered.
    const buttons = canvas.getAllByRole("button", { name: "Recover" });
    await expect(buttons[0]).toBeEnabled();
    await expect(buttons[2]).toBeDisabled();
  },
};

export const FlagOff: Story = {
  beforeEach: () => {
    mocked(useLaunchDarkly).mockReturnValue(flagDefaults);
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText("production");
    await expect(
      within(canvasElement).queryByRole("button", { name: "Display" }),
    ).toBeNull();
  },
};

export const VercelManagedTeam: Story = {
  args: {
    team: {
      id: 2,
      slug: "acme",
      name: "Acme Corp",
      creator: 1,
      suspended: false,
      referralCode: "ACME01",
      referredBy: null,
      managedBy: "vercel",
    },
  },
  play: FlagOff.play,
};

export const NoProjectSelected: Story = {
  args: { projectFilter: undefined },
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    await within(canvasElement).findByRole("heading", {
      name: "Select a project",
    });
  },
};

export const Empty: Story = {
  beforeEach: () => {
    mockDeleted([]);
  },
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    await within(canvasElement).findByRole("heading", {
      name: "No recently deleted deployments",
    });
  },
};

// A built-in developer: may recover everything but production deployments.
export const WithoutPermission: Story = {
  beforeEach: () => {
    mocked(useHasProjectAdminPermissions).mockReturnValue(false);
    mocked(useHasCustomRolePermission).mockImplementation(
      (_teamId, _action, _resource, nonCustomRoleResult) => nonCustomRoleResult,
    );
  },
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    const buttons = await within(canvasElement).findAllByRole("button", {
      name: "Recover",
    });
    await expect(buttons[0]).toBeDisabled();
    await expect(buttons[1]).toBeEnabled();
    await userEvent.hover(buttons[0]);
    await expectTooltip(/do not have permission to recover/);
  },
};

export const UnrecoverableTooltip: Story = {
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    const buttons = await within(canvasElement).findAllByRole("button", {
      name: "Recover",
    });
    await userEvent.hover(buttons[2]);
    await expectTooltip("Preview deployments can't be recovered.");
  },
};

export const DisabledFilterTooltip: Story = {
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    await userEvent.hover(
      await within(canvasElement).findByLabelText("Search deployments"),
    );
    await expectTooltip("Not available for recently deleted deployments.");
  },
};

export const ListRequestFailed: Story = {
  beforeEach: () => {
    mocked(useDeletedDeployments).mockReturnValue({
      data: undefined,
      hasError: true,
      isLoading: false,
    });
  },
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    await expect(
      await within(canvasElement).findByRole("status"),
    ).toHaveTextContent("Unable to load deleted deployments.");
  },
};

export const ConfirmRecover: Story = {
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    await userEvent.click(
      (
        await within(canvasElement).findAllByRole("button", {
          name: "Recover",
        })
      )[0],
    );
    await screen.findByRole("dialog", { name: "Recover production-eu?" });
  },
};
