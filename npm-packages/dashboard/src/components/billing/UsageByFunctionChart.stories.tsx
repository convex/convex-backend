import type { Meta, StoryObj } from "@storybook/nextjs";
import { useState } from "react";
import { DailyFunctionMetrics } from "hooks/usageMetrics";
import { rootComponentPath } from "api/usage";
import { Sheet } from "@ui/Sheet";
import { UsageByFunctionChart } from "./UsageByFunctionChart";

function Wrapper(
  args: Omit<
    React.ComponentProps<typeof UsageByFunctionChart>,
    "selectedDate" | "setSelectedDate"
  >,
) {
  const [selectedDate, setSelectedDate] = useState<number | null>(null);
  return (
    <UsageByFunctionChart
      {...args}
      selectedDate={selectedDate}
      setSelectedDate={setSelectedDate}
    />
  );
}

const functions = [
  "fellowship.js:join",
  "fellowship.js:leave",
  "ring.js:carry",
  "ring.js:destroy",
  "shire.js:listHobbits",
  "shire.js:planParty",
  "rivendell.js:holdCouncil",
  "moria.js:lightTorch",
  "rohan.js:summonRiders",
  "gondor.js:lightBeacons",
];

const rows: DailyFunctionMetrics[] = [...Array(14).keys()].flatMap(
  (dayIndex) => {
    const ds = `2023-07-${(dayIndex + 1).toString().padStart(2, "0")}`;
    return functions.map((fn, fnIndex) => ({
      ds,
      projectId: 1,
      function: fn,
      componentPath: rootComponentPath,
      deploymentType: fnIndex % 3 === 0 ? "dev" : "prod",
      callCount: 1000 + fnIndex * 400 + dayIndex * 60,
      databaseIO: 0,
      queryMutationCompute: 0,
      actionComputeConvex: 0,
      actionComputeNode: 0,
      actionComputeUser: 0,
      searchQueries: 0,
      dataEgress: 0,
      aiGatewayCost: 0,
    }));
  },
);

const meta = {
  component: Wrapper,
  args: {
    rows,
    getValue: (row) => row.callCount,
    quantityType: "unit",
    showProject: false,
  },
  render: (args) => (
    <Sheet>
      <Wrapper {...args} />
    </Sheet>
  ),
} satisfies Meta<typeof Wrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Standard: Story = {};
