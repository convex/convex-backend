import { useContext } from "react";
import { CheckIcon, MixerVerticalIcon } from "@radix-ui/react-icons";
import { Menu, MenuItem } from "@ui/Menu";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";
import { useGlobalLocalStorage } from "@common/lib/useGlobalLocalStorage";

/** A Health card's display options menu, for picking how its chart is drawn. */
export function ChartViewMenu<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** The menu button's accessible name, such as "Failure rate display options". */
  label: string;
  options: { label: string; value: T }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <Menu
      placement="bottom-end"
      buttonProps={{
        "aria-label": label,
        tip: "Display options",
        size: "xs",
        variant: "neutral",
        inline: true,
        icon: <MixerVerticalIcon className="text-content-tertiary" />,
      }}
    >
      {options.map((option) => (
        <MenuItem key={option.value} action={() => onChange(option.value)}>
          <CheckIcon
            className={
              value === option.value
                ? "text-content-primary"
                : "text-transparent"
            }
          />
          {option.label}
        </MenuItem>
      ))}
    </Menu>
  );
}

export type StackableView = "lineChart" | "stackedArea";

export const STACKABLE_VIEW_OPTIONS: { label: string; value: StackableView }[] =
  [
    { label: "Line chart", value: "lineChart" },
    { label: "Stacked area chart", value: "stackedArea" },
  ];

/**
 * The view picked for a Health chart, such as "function-calls", remembered in
 * local storage. Switching views logs a "switch chart style" event.
 */
export function useChartView<T extends string>(chart: string, defaultView: T) {
  const [view, setView] = useGlobalLocalStorage<T>(
    `health-${chart}-view`,
    defaultView,
  );
  const { useLogDeploymentEvent } = useContext(DeploymentInfoContext);
  const log = useLogDeploymentEvent();
  const changeView = (next: T) => {
    if (next !== view) {
      log("switch chart style", { chart, style: next });
    }
    setView(next);
  };
  return [view, changeView] as const;
}
