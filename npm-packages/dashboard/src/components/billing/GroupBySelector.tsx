import { Combobox, Option } from "@ui/Combobox";
import { Tooltip } from "@ui/Tooltip";
import { ReactNode } from "react";
import { UsageMetricKey, usePostHog } from "hooks/usePostHog";

// Base type for most sections (no byTable)
export type GroupBy = "byType" | "byProject";

// Extended type for Database section (includes byTable)
export type DatabaseGroupBy = GroupBy | "byTable";

// Extended type for business sections (includes byDeploymentClass)
export type BusinessGroupBy = GroupBy | "byDeploymentClass";

// Extended type for business database storage sections (includes byDeploymentClass and byTable)
export type BusinessDatabaseGroupBy = BusinessGroupBy | "byTable";

// Extended type for the deployments section (includes byStatus: active vs paused)
export type DeploymentGroupBy = BusinessGroupBy | "byStatus";

// Options for base GroupBy (byType, byProject)
export const GROUP_BY_OPTIONS: Option<GroupBy>[] = [
  { label: "Type", value: "byType" },
  { label: "Project", value: "byProject" },
];

// Options for DatabaseGroupBy (byType, byProject, byTable)
export const DATABASE_GROUP_BY_OPTIONS: Option<DatabaseGroupBy>[] = [
  { label: "Type", value: "byType" },
  { label: "Project", value: "byProject" },
  { label: "Table", value: "byTable" },
];

// Options for BusinessGroupBy (byType, byProject, byDeploymentClass)
export const BUSINESS_GROUP_BY_OPTIONS: Option<BusinessGroupBy>[] = [
  { label: "Type", value: "byType" },
  { label: "Project", value: "byProject" },
  { label: "Deployment class", value: "byDeploymentClass" },
];

// Options for the deployments section (byType, byProject, byDeploymentClass, byStatus)
export const DEPLOYMENT_GROUP_BY_OPTIONS: Option<DeploymentGroupBy>[] = [
  { label: "Type", value: "byType" },
  { label: "Project", value: "byProject" },
  { label: "Deployment class", value: "byDeploymentClass" },
  { label: "Status", value: "byStatus" },
];

// Options for BusinessDatabaseGroupBy (byType, byProject, byDeploymentClass, byTable)
export const BUSINESS_DATABASE_GROUP_BY_OPTIONS: Option<BusinessDatabaseGroupBy>[] =
  [
    { label: "Type", value: "byType" },
    { label: "Project", value: "byProject" },
    { label: "Table", value: "byTable" },
    { label: "Deployment class", value: "byDeploymentClass" },
  ];

// Type for the AI Gateway section (byModel instead of byType; the section has
// no per-type query yet)
export type AiGatewayGroupBy = "byProject" | "byModel" | "byFunction";

// Options for AiGatewayGroupBy (byProject, byModel)
export const AI_GATEWAY_GROUP_BY_OPTIONS: Option<AiGatewayGroupBy>[] = [
  { label: "Project", value: "byProject" },
  { label: "Model", value: "byModel" },
  { label: "Function", value: "byFunction" },
];

// Sections whose usage the per-function query reports
export type FunctionGroupBy = GroupBy | "byFunction";
export type BusinessFunctionGroupBy = BusinessGroupBy | "byFunction";

export const FUNCTION_GROUP_BY_OPTIONS: Option<FunctionGroupBy>[] = [
  { label: "Type", value: "byType" },
  { label: "Project", value: "byProject" },
  { label: "Function", value: "byFunction" },
];

export const BUSINESS_FUNCTION_GROUP_BY_OPTIONS: Option<BusinessFunctionGroupBy>[] =
  [
    { label: "Type", value: "byType" },
    { label: "Project", value: "byProject" },
    { label: "Function", value: "byFunction" },
    { label: "Deployment class", value: "byDeploymentClass" },
  ];

export function GroupBySelector<T extends string>({
  metric,
  value,
  onChange,
  options,
  disabledOptions,
}: {
  /** Identifies the metric in analytics events. */
  metric: UsageMetricKey;
  value: T;
  onChange: (newValue: T) => void;
  options: Option<T>[];
  /** Map of option value -> tooltip explaining why it is disabled. */
  disabledOptions?: Partial<Record<T, ReactNode>>;
}) {
  const { capture } = usePostHog();
  const mergedOptions = disabledOptions
    ? options.map((option) =>
        disabledOptions[option.value] !== undefined
          ? { ...option, disabled: true }
          : option,
      )
    : options;
  return (
    <Combobox
      label="Group by"
      options={mergedOptions}
      selectedOption={value}
      setSelectedOption={(newValue) => {
        if (newValue !== null) {
          if (newValue !== value) {
            capture("usage_group_by_changed", {
              metric,
              from: value,
              to: newValue,
            });
          }
          onChange(newValue);
        }
      }}
      disableSearch
      buttonClasses="w-fit"
      optionsWidth="fit"
      Option={({ label, value: optionValue, inButton }) =>
        inButton ? (
          <span>
            <span className="font-semibold">Group by:</span> {label}
          </span>
        ) : (
          <Tooltip
            tip={disabledOptions?.[optionValue]}
            side="right"
            className="w-full text-left"
          >
            {label}
          </Tooltip>
        )
      }
    />
  );
}
