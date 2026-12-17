import { useCallback, useRef } from "react";
import { usePostHog as usePostHogOriginal } from "posthog-js/react";
import { FiltersAppliedProperties } from "@common/features/data/lib/filterAnalytics";

// Map of event names to their properties (use `never` if no properties).
export type PostHogEventMap = {
  created_project: never;
  deleted_projects: never;
  created_table: never;
  add_documents: {
    count: number;
  };
  added_environment_variables: {
    count: number;
  };
  uploaded_files: {
    count: number;
  };
  ran_custom_query: never;
  copied_query_result: never;
  upgraded_to_pro: never;
  added_integration: {
    kind: string;
  };
  paused_deployment: never;
  generated_deploy_key: {
    type: string;
  };
  deleted_deploy_key: {
    type: string;
  };
  created_backup: {
    includedStorage: boolean;
  };
  // How the command palette was opened.
  command_palette_opened: {
    via:
      | "hotkey"
      | "slash"
      | "button"
      | "project-selector"
      | "deployment-selector"
      | "backup-restore-from";
  };
  command_palette_item_selected: {
    kind: string;
    // `null` when the palette was opened without going through `trackOpened`.
    via: PostHogEventMap["command_palette_opened"]["via"] | null;
  };
  data_filters_applied: FiltersAppliedProperties;
  usage_function_breakdown_metric_changed: {
    metric: string;
  };
  usage_function_breakdown_page_changed: {
    metric: string;
    page: number;
    totalPages: number;
  };
  usage_function_breakdown_show_more_clicked: {
    metric: string;
    // Number of function rows visible after the click.
    shownCount: number;
    totalCount: number;
  };
  // A usage metric's "Group by" selection changed, e.g. from "byProject" to
  // "byFunction".
  usage_group_by_changed: {
    metric: UsageMetricKey;
    from: string;
    to: string;
  };
  // The View functions button on a project in a metric's project legend.
  usage_view_functions_clicked: {
    metric: UsageMetricKey;
  };
  usage_function_view_show_more_clicked: {
    metric: UsageMetricKey;
    // Number of functions listed after the click, excluding "All other functions".
    shownCount: number;
    totalCount: number;
  };
  // The Export CSV button in a usage section, e.g. exportName "Database I/O"
  // and chartName "by Project".
  usage_csv_exported: {
    exportName: string;
    chartName: string;
  };
  team_landing_view_changed: {
    view: TeamLandingView;
  };
  // Properties describe the list's filter state but never its values: no
  // search text, project names, tag names, or member ids.
  team_landing_project_opened: {
    // "card" for the card itself, "quick_link" for one of its deployment pills.
    via: "card" | "quick_link";
    target: ProjectCardTarget;
    // 1-based position in the whole list, counting earlier pages.
    position: number;
    layout: "grid" | "list";
    hasSearchQuery: boolean;
    tagFilterCount: number;
  };
  team_landing_deployment_opened: {
    // 1-based position in the whole list, counting earlier pages.
    position: number;
    deploymentType: string;
    sort: string;
    typeFilter: string;
    // "unknown" when a creator is selected before the member's profile loads.
    creatorFilter: "all" | "me" | "other" | "unknown";
    hasProjectFilter: boolean;
    hasSearchQuery: boolean;
  };
};

export type TeamLandingView = "projects" | "deployments";

export type ProjectCardTarget =
  | "production"
  | "development"
  | "recent"
  | "deployments"
  | "your_deployments";

export type UsageMetricKey =
  | "deployments"
  | "functionCalls"
  | "compute"
  | "databaseStorage"
  | "databaseIO"
  | "searchStorage"
  | "aiGateway"
  | "dataEgress"
  | "searchQueries";

export type PostHogEvent = keyof PostHogEventMap;

// Type-safe wrapper around PostHog's capture function, only allows capturing
// events with predefined event names and their specific properties.
export function usePostHog() {
  const posthog = usePostHogOriginal();
  const posthogRef = useRef(posthog);
  posthogRef.current = posthog;

  // Captures a custom event by name, with properties as required.
  const capture = useCallback(
    <E extends PostHogEvent>(
      event: E,
      ...args: PostHogEventMap[E] extends never
        ? []
        : [properties: PostHogEventMap[E]]
    ) => {
      posthogRef.current?.capture(event, args[0]);
    },
    [],
  );

  return {
    capture,
    posthog, // Expose the original PostHog instance for advanced use cases.
  };
}
