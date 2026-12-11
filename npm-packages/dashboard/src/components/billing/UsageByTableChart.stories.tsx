import type { Meta, StoryObj } from "@storybook/nextjs";
import { useState } from "react";
import { DailyMetricByTable } from "hooks/usageMetrics";
import { Sheet } from "@ui/Sheet";
import { UsageByTableChart } from "./UsageByTableChart";

function Wrapper(
  args: Omit<
    React.ComponentProps<typeof UsageByTableChart>,
    "selectedDate" | "setSelectedDate"
  >,
) {
  const [selectedDate, setSelectedDate] = useState<number | null>(null);
  return (
    <UsageByTableChart
      {...args}
      selectedDate={selectedDate}
      setSelectedDate={setSelectedDate}
    />
  );
}

const rows: DailyMetricByTable[] = [...Array(14).keys()].flatMap((dayIndex) => {
  const ds = `2023-07-${(dayIndex + 1).toString().padStart(2, "0")}`;
  return [
    { ds, projectId: 1, tableName: "hobbits", value: (dayIndex + 1) * 1000 },
    {
      ds,
      projectId: 1,
      tableName: "ring_bearers",
      value: (14 - dayIndex) * 800,
    },
    { ds, projectId: 2, tableName: "wizards", value: 3000 + dayIndex * 200 },
    { ds, projectId: "_rest", tableName: "_rest", value: dayIndex * 150 },
  ];
});

const meta = {
  component: Wrapper,
  args: { rows, quantityType: "storage", isGauge: true },
  render: (args) => (
    <Sheet>
      <Wrapper {...args} />
    </Sheet>
  ),
} satisfies Meta<typeof Wrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Standard: Story = {};

const realms = [
  "shire",
  "bree",
  "rivendell",
  "moria",
  "lothlorien",
  "rohan",
  "gondor",
  "mordor",
  "isengard",
  "fangorn",
  "erebor",
  "mirkwood",
];

export const ManyTables: Story = {
  args: {
    rows: [...Array(14).keys()].flatMap((dayIndex) => {
      const ds = `2023-07-${(dayIndex + 1).toString().padStart(2, "0")}`;
      return realms.flatMap((realm, realmIndex) => [
        {
          ds,
          projectId: 1,
          tableName: `${realm}_residents`,
          value: 1000 + realmIndex * 300 + dayIndex * 50,
        },
        {
          ds,
          projectId: 2,
          tableName: `${realm}_roads`,
          value: 500 + realmIndex * 120 + dayIndex * 30,
        },
      ]);
    }),
  },
};
