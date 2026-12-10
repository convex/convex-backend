import { Meta, StoryObj } from "@storybook/nextjs";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { fn } from "storybook/test";

const meta = {
  component: ConfirmationDialog,
  args: {
    onClose: fn(),
    onConfirm: async () => {},
    confirmText: "Delete",
    dialogTitle: "Delete project",
    dialogBody:
      "This permanently deletes the project and all of its deployments.",
    validationText: "Delete fellowship-of-the-ring",
  },
} satisfies Meta<typeof ConfirmationDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithValidation: Story = {};

export const WithoutValidation: Story = {
  args: { validationText: undefined },
};
