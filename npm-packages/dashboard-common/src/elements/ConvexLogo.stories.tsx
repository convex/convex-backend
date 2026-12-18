import type { Meta, StoryObj } from "@storybook/nextjs";
import { ConvexLogo } from "./ConvexLogo";

const meta = {
  component: ConvexLogo,
} satisfies Meta<typeof ConvexLogo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
