import { Meta, StoryObj } from "@storybook/nextjs";
import { getRouter } from "@storybook/nextjs/router.mock";
import {
  expect,
  fn,
  mocked,
  screen,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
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
  teamSlug: "fellowship",
  name: "Mithril Vault",
  slug: "mithril-vault",
  createTime: now - 90 * day,
  prodDeploymentName: "musical-otter-456",
  devDeploymentName: "happy-capybara-123",
  prodDeploymentReference: "production",
  devDeploymentReference: "dev/frodo",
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
    reference: "dev/frodo",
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
    reference: "production-rivendell",
    daysAgo: 0.1,
  }),
  deleted({
    id: 22,
    name: "calm-otter-456",
    deploymentType: "dev",
    reference: "dev/samwise",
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
      slug: "fellowship",
      name: "The Fellowship",
      creator: 1,
      suspended: false,
      referralCode: "FELLOW01",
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
    mocked(useProfile).mockReturnValue({
      id: 1,
      email: "frodo@fellowship.example",
    });
    mocked(useTeamMembers).mockReturnValue([
      {
        id: 1,
        email: "frodo@fellowship.example",
        name: "Frodo Baggins",
        role: "admin",
      },
      {
        id: 2,
        email: "samwise@fellowship.example",
        name: "Samwise Gamgee",
        role: "developer",
      },
    ]);
    mocked(usePaginatedProjects).mockReturnValue({
      items: [project],
      pagination: { hasMore: false },
      isLoading: false,
      isLoadingPage: false,
    });
    mocked(useProjectById).mockImplementation((id) => ({
      project: id === project.id ? project : undefined,
      isLoading: false,
      error: undefined,
    }));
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

const openFilterMenu = async (canvasElement: HTMLElement) => {
  await userEvent.click(
    await within(canvasElement).findByRole("button", { name: "Filter" }),
  );
};

const showRecentlyDeleted = async (canvasElement: HTMLElement) => {
  await openFilterMenu(canvasElement);
  await userEvent.click(await screen.findByRole("option", { name: "Status" }));
  await userEvent.click(
    await screen.findByRole("option", { name: "Recently deleted" }),
  );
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

export const LiveWithFilters: Story = {
  parameters: { nextjs: { router: { query: { type: "dev", creator: "1" } } } },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", {
      name: "Remove type filter",
    });
  },
};

export const EditFilterChip: Story = {
  parameters: {
    ...openPopoverA11y,
    nextjs: { router: { query: { type: "dev" } } },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", {
        name: "Type: Development",
      }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Production" }),
    );
    await expect(getRouter().push).toHaveBeenCalledWith(
      { query: { type: "prod" } },
      undefined,
      { shallow: true },
    );
  },
};

export const ProjectSearchResetsOnClose: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    const chip = await within(canvasElement).findByRole("button", {
      name: /^Project:/,
    });
    await userEvent.click(chip);
    await userEvent.keyboard("shire");
    await waitFor(() =>
      expect(usePaginatedProjects).toHaveBeenLastCalledWith(
        2,
        expect.objectContaining({ q: "shire" }),
      ),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByPlaceholderText("Search projects...")).toBeNull(),
    );
    await waitFor(() =>
      expect(usePaginatedProjects).toHaveBeenLastCalledWith(
        2,
        expect.objectContaining({ q: "" }),
      ),
    );
  },
};

export const ProjectChipOutsideSearchResults: Story = {
  beforeEach: () => {
    mocked(usePaginatedProjects).mockReturnValue({
      items: [],
      pagination: { hasMore: false },
      isLoading: false,
      isLoadingPage: false,
    });
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", {
      name: "Project: Mithril Vault",
    });
  },
};

export const FilterMenu: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await openFilterMenu(canvasElement);
    await screen.findByRole("option", { name: "Status" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: "Filter by" })).toBeNull(),
    );
  },
};

export const RecentlyDeleted: Story = {
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    const canvas = within(canvasElement);
    await canvas.findByText("production-rivendell");
    await expect(canvas.queryByLabelText("Search deployments")).toBeNull();
    await canvas.findByRole("button", { name: "Remove status filter" });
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
      within(canvasElement).queryByRole("button", { name: "Filter" }),
    ).toBeNull();
  },
};

export const VercelManagedTeam: Story = {
  args: {
    team: {
      id: 2,
      slug: "fellowship",
      name: "The Fellowship",
      creator: 1,
      suspended: false,
      referralCode: "FELLOW01",
      referredBy: null,
      managedBy: "vercel",
    },
  },
  play: FlagOff.play,
};

export const NoProjectSelected: Story = {
  args: { projectFilter: undefined },
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    await within(canvasElement).findByRole("heading", {
      name: "Select a project",
    });
  },
};

export const FilterMenuKeyboard: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await openFilterMenu(canvasElement);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await screen.findByRole("combobox", { name: "Type" });
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect(getRouter().push).toHaveBeenCalledWith(
      { query: { type: "dev" } },
      undefined,
      { shallow: true },
    );
  },
};

export const FilterMenuHighlightsMatches: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: /^Project:/ }),
    );
    await userEvent.keyboard("mith");
    await expect(await screen.findByText("Mith")).toHaveClass(
      "text-content-accent",
    );
  },
};

export const CreatorSearch: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await openFilterMenu(canvasElement);
    await userEvent.click(
      await screen.findByRole("option", { name: "Creator" }),
    );
    await userEvent.keyboard("sam");
    await screen.findByPlaceholderText("Search members...");
    await screen.findByRole("option", { name: "Samwise Gamgee" });
    await waitFor(() =>
      expect(
        screen.queryByRole("option", { name: "Frodo Baggins" }),
      ).toBeNull(),
    );
  },
};

export const FilterMenuArrowKeys: Story = {
  parameters: openPopoverA11y,
  play: async ({ canvasElement }) => {
    await openFilterMenu(canvasElement);
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    await screen.findByRole("combobox", { name: "Type" });
    await userEvent.keyboard("{ArrowLeft}");
    await screen.findByRole("combobox", { name: "Filter by" });
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}");
    await screen.findByRole("combobox", { name: "Status" });
    await userEvent.keyboard("{Backspace}");
    await screen.findByRole("combobox", { name: "Filter by" });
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

export const PausedFilters: Story = {
  parameters: { nextjs: { router: { query: { type: "dev" } } } },
  play: async ({ canvasElement }) => {
    await showRecentlyDeleted(canvasElement);
    const paused = await within(canvasElement).findByText("1 filter paused");
    await userEvent.hover(paused);
    await expectTooltip(/type filters apply again/);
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
    await screen.findByRole("dialog", {
      name: "Recover production-rivendell?",
    });
  },
};
