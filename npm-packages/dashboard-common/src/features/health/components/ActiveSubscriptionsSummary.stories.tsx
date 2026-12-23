import type { Meta, StoryObj } from "@storybook/nextjs";
import { ActiveSubscriptionsCount } from "./ActiveSubscriptionsSummary";

const hourOfHistory = Array.from({ length: 60 }, (_, i) =>
  Math.round(120 + 30 * Math.sin(i / 6) + i * 0.4),
);

const meta = {
  component: ActiveSubscriptionsCount,
  args: { count: 137, history: hourOfHistory },
  render: (args) => (
    <div className="flex h-36">
      <ActiveSubscriptionsCount {...args} />
    </div>
  ),
} satisfies Meta<typeof ActiveSubscriptionsCount>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Large: Story = {
  args: { count: 48213, history: hourOfHistory.map((v) => v * 350) },
};

export const PartialHour: Story = {
  args: {
    count: 12,
    history: hourOfHistory.map((v, i) => (i < 40 ? null : v / 10)),
  },
};

export const Initializing: Story = {
  args: { count: undefined, history: undefined },
};
