import { Meta, StoryObj } from "@storybook/nextjs";
import { expect, fn, mocked, userEvent, within } from "storybook/test";
import { useDeletedProjects, useRecoverProject } from "api/projects";
import { useIsCurrentMemberTeamAdmin } from "api/roles";
import { DeletedProjectGrid } from "./RecentlyDeletedProjects";

const now = Date.now();
const day = 24 * 60 * 60 * 1000;

const meta = {
  component: DeletedProjectGrid,
  args: { teamId: 1, showAsList: false },
  beforeEach: () => {
    mocked(useIsCurrentMemberTeamAdmin).mockReturnValue(true);
    mocked(useRecoverProject).mockReturnValue(fn());
    mocked(useDeletedProjects).mockReturnValue({
      data: {
        items: [
          {
            id: 1,
            name: "Rivendell",
            slug: "rivendell",
            deletedAt: now - day,
            recoverableUntil: now + 6 * day,
          },
          {
            id: 2,
            name: "Minas Tirith",
            slug: "minas-tirith",
            deletedAt: now - 3 * day,
            recoverableUntil: now + 4 * day,
          },
        ],
        pagination: { hasMore: false },
      },
      hasError: false,
      isLoading: false,
    });
  },
} satisfies Meta<typeof DeletedProjectGrid>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Grid: Story = {};

export const List: Story = { args: { showAsList: true } };

export const NotTeamAdmin: Story = {
  beforeEach: () => {
    mocked(useIsCurrentMemberTeamAdmin).mockReturnValue(false);
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText("Rivendell");
    await expect(
      within(canvasElement).queryByRole("button", { name: "Recover" }),
    ).toBeNull();
  },
};

export const Empty: Story = {
  beforeEach: () => {
    mocked(useDeletedProjects).mockReturnValue({
      data: { items: [], pagination: { hasMore: false } },
      hasError: false,
      isLoading: false,
    });
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("heading", {
      name: "No recently deleted projects",
    });
  },
};

export const ListRequestFailed: Story = {
  beforeEach: () => {
    mocked(useDeletedProjects).mockReturnValue({
      data: undefined,
      hasError: true,
      isLoading: false,
    });
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole("status"),
    ).toHaveTextContent("Unable to load deleted projects.");
  },
};

export const ConfirmRecover: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(
      (
        await within(canvasElement).findAllByRole("button", {
          name: "Recover",
        })
      )[0],
    );
    await within(document.body).findByRole("dialog", {
      name: "Recover Rivendell?",
    });
  },
};
