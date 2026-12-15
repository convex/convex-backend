import { Meta, StoryObj } from "@storybook/nextjs";
import { expect, userEvent } from "storybook/test";
import { HelpTooltip } from "./HelpTooltip";

const meta = {
  component: HelpTooltip,
} satisfies Meta<typeof HelpTooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children: "This is a helpful tip",
  },
};

export const CustomAriaLabel: Story = {
  args: {
    children: "The number of function calls made by your team this month.",
    "aria-label": "Function Calls details",
  },
};

export const Focused: Story = {
  args: {
    children: "This is a helpful tip",
  },
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(
      canvas.getByRole("button", { name: "Show help" }),
    ).toHaveFocus();
  },
};
