import { useState } from "react";
import {
  Cross2Icon,
  InfoCircledIcon,
  MixerHorizontalIcon,
} from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { Combobox, MAX_DISPLAYED_OPTIONS } from "@ui/Combobox";
import { DropdownButton } from "@ui/DropdownButton";
import { Popover } from "@ui/Popover";
import { TextInput } from "@ui/TextInput";
import { Tooltip } from "@ui/Tooltip";
import { cn } from "@ui/cn";
import { useProjectById } from "api/projects";
import { DeletionStatus } from "elements/DisplayMenu";
import { PickerList, PickerListItem } from "elements/PickerList";
import {
  DeploymentsWithFilters,
  PrefixedOption,
  SORT_OPTIONS,
  TYPE_FILTER_OPTIONS,
} from "./DeploymentList";

type Field = "status" | "project" | "type" | "creator";

const ACTIVE =
  "bg-yellow-100/50 dark:bg-yellow-600/20 hover:bg-yellow-100 dark:hover:bg-yellow-600/50";

const FIELD_LABELS: Record<Field, string> = {
  status: "Status",
  project: "Project",
  type: "Type",
  creator: "Creator",
};

const STATUS_OPTIONS = [
  { label: "Live", value: "live" },
  { label: "Recently deleted", value: "deleted" },
];

type FilterBarProps = {
  filters: DeploymentsWithFilters;
  projectFilter?: number;
  status: DeletionStatus;
  onStatusChange: (status: DeletionStatus) => void;
};

/**
 * The deployments toolbar: each active filter is a chip whose value can be
 * edited in place, and "Filter" adds one. The recently deleted list supports
 * only a project filter, so while the status filter selects it the other
 * filters are paused.
 */
export function DeploymentFilterBar(props: FilterBarProps) {
  const { filters, projectFilter, status } = props;
  if (status === "deleted") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <FilterChip {...props} field="status" />
        <FilterChip {...props} field="project" />
        <PausedFilters filters={filters} />
      </div>
    );
  }
  const active: Field[] = [];
  if (projectFilter !== undefined) active.push("project");
  if (filters.typeFilter !== "all") active.push("type");
  if (filters.creatorFilter !== "all") active.push("creator");
  return (
    <div className="@container">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-52 shrink-0">
          <TextInput
            placeholder="Search deployments"
            value={filters.searchQuery}
            onChange={(e) => filters.setSearchQuery(e.target.value)}
            type="search"
            id="Search deployments"
            isSearchLoading={
              filters.isLoading &&
              filters.debouncedQuery === filters.searchQuery
            }
          />
        </div>
        <AddFilter {...props} active={active} />
        {/* Narrow toolbars move the chips to their own full-width line below
          the search and sort. */}
        {active.length > 0 && (
          <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-2 @4xl:order-0 @4xl:flex-1 @4xl:basis-0">
            {active.map((field) => (
              <FilterChip key={field} {...props} field={field} />
            ))}
            {active.length > 1 && (
              <Button
                variant="unstyled"
                className="px-1.5 text-sm text-content-secondary hover:text-content-primary"
                onClick={() =>
                  active.forEach((f) => setField(f, defaultValue(f), props))
                }
              >
                Clear
              </Button>
            )}
          </div>
        )}
        <Combobox
          label="Sort"
          className="ml-auto"
          Option={(p) => (
            <PrefixedOption prefix="Sort:" defaultValue="" {...p} />
          )}
          options={[...SORT_OPTIONS]}
          selectedOption={filters.sort}
          setSelectedOption={(v) => {
            if (v) filters.setSort(v);
          }}
          disableSearch
          buttonClasses="w-fit"
          innerButtonClasses={
            filters.sort !== "lastDeployTime:desc" ? ACTIVE : ""
          }
        />
      </div>
    </div>
  );
}

function defaultValue(field: Field) {
  return field === "status" ? "live" : "all";
}

function setField(field: Field, value: string, props: FilterBarProps) {
  if (field === "status") props.onStatusChange(value as DeletionStatus);
  if (field === "project") props.filters.setProjectFilter(value);
  if (field === "type") props.filters.setTypeFilter(value);
  if (field === "creator") props.filters.setCreatorFilter(value);
}

function selectedValue(field: Field, props: FilterBarProps) {
  if (field === "status") return props.status;
  if (field === "project") return props.projectFilter?.toString();
  if (field === "type") return props.filters.typeFilter;
  return props.filters.creatorFilter;
}

function fieldOptions(field: Field, filters: DeploymentsWithFilters) {
  if (field === "status") return STATUS_OPTIONS;
  const options =
    field === "project"
      ? filters.projectOptions
      : field === "type"
        ? [...TYPE_FILTER_OPTIONS]
        : filters.memberOptions;
  return options.filter((o) => o.value !== "all");
}

// Matches the chips of the data page's filter bar at toolbar height: the
// label opens the value list, and × removes the filter.
function FilterChip(props: FilterBarProps & { field: Field }) {
  const { field } = props;
  const selected = selectedValue(field, props);
  const selectedLabel = fieldOptions(field, props.filters).find(
    (o) => o.value === selected,
  )?.label;
  // The project list holds only the current search results, so the chip
  // looks up the selected project on its own.
  const { project } = useProjectById(
    field === "project" ? props.projectFilter : undefined,
  );
  // The project chip of the deleted view has no value until a project is
  // picked.
  const removable = selected !== undefined;
  return (
    <div className="flex h-[34px] max-w-72 min-w-0 items-stretch overflow-hidden rounded-md border bg-background-secondary text-sm has-aria-expanded:border-border-selected">
      <Popover
        placement="bottom-start"
        portal
        asChild
        padding={false}
        className="w-72"
        button={
          <Button
            variant="unstyled"
            className={cn(
              "flex h-full min-w-0 items-center gap-1 pl-2.5 hover:bg-background-tertiary",
              removable ? "pr-1" : "pr-2.5",
            )}
          >
            <span className="font-semibold">{FIELD_LABELS[field]}:</span>
            <span
              className={cn(
                "truncate",
                (field === "project"
                  ? !project
                  : selectedLabel === undefined) && "text-content-secondary",
              )}
            >
              {field === "project"
                ? project
                  ? project.name || project.slug
                  : "Choose a project"
                : selectedLabel}
            </span>
          </Button>
        }
      >
        {({ close }) => (
          <FieldValueList {...props} field={field} close={close} />
        )}
      </Popover>
      {removable && (
        <Button
          variant="unstyled"
          aria-label={"Remove " + field + " filter"}
          tip={"Remove " + field + " filter"}
          onClick={() => setField(field, defaultValue(field), props)}
          className="mr-1.5 flex items-center self-center rounded-full p-0.5 text-content-secondary hover:bg-background-tertiary hover:text-content-primary"
          icon={<Cross2Icon className="size-3.5" />}
        />
      )}
    </div>
  );
}

function AddFilter(props: FilterBarProps & { active: Field[] }) {
  return (
    <Popover
      placement="bottom-start"
      portal
      asChild
      padding={false}
      className="w-72"
      button={({ open }) => (
        <DropdownButton
          open={open}
          icon={<MixerHorizontalIcon className="size-4" />}
          className="w-fit"
        >
          Filter
        </DropdownButton>
      )}
    >
      {({ close }) => <AddFilterPanel {...props} close={close} />}
    </Popover>
  );
}

function AddFilterPanel(
  props: FilterBarProps & { active: Field[]; close: () => void },
) {
  const { active } = props;
  const [step, setStep] = useState<Field>();
  if (step === undefined) {
    const items: PickerListItem[] = (
      ["project", "type", "creator", "status"] as const
    )
      .filter((f) => !active.includes(f))
      .map((f) => ({
        key: f,
        label: FIELD_LABELS[f],
        hasSubmenu: true,
        onSelect: () => setStep(f),
      }));
    return <PickerList label="Filter by" items={items} onClose={props.close} />;
  }
  return (
    <FieldValueList
      key={step}
      {...props}
      field={step}
      onBack={() => setStep(undefined)}
    />
  );
}

function FieldValueList(
  props: FilterBarProps & {
    field: Field;
    close: () => void;
    onBack?: () => void;
  },
) {
  const { field, filters, close, onBack } = props;
  const options = fieldOptions(field, filters);
  const truncated =
    field === "project" && options.length >= MAX_DISPLAYED_OPTIONS;
  const selected = selectedValue(field, props);
  return (
    <PickerList
      label={FIELD_LABELS[field]}
      searchPlaceholder={
        field === "project"
          ? "Search projects..."
          : field === "creator"
            ? "Search members..."
            : undefined
      }
      onClose={close}
      onBack={onBack}
      onQueryChange={
        field === "project" ? filters.setProjectSearchFilter : undefined
      }
      isLoading={field === "project" && filters.isLoadingProjects}
      footer={
        truncated &&
        "Showing the first " +
          MAX_DISPLAYED_OPTIONS +
          " projects. Search to find others."
      }
      items={options.map((o) => ({
        key: o.value,
        label: o.label,
        selected: o.value === selected,
        onSelect: () => {
          setField(field, o.value, props);
          close();
        },
      }))}
    />
  );
}

// Filters the deleted list can't apply stay set and apply again in the live
// view.
function PausedFilters({ filters }: { filters: DeploymentsWithFilters }) {
  const paused = [
    filters.searchQuery && "search",
    filters.typeFilter !== "all" && "type",
    filters.creatorFilter !== "all" && "creator",
  ].filter((p): p is string => !!p);
  if (paused.length === 0) return null;
  return (
    <Tooltip
      tip={
        "Recently deleted deployments can only be filtered by project. Your " +
        paused.join(", ") +
        " filters apply again when you go back to live deployments."
      }
    >
      <span className="flex items-center gap-1 px-1.5 text-sm text-content-secondary">
        <InfoCircledIcon />
        {paused.length === 1
          ? "1 filter paused"
          : paused.length + " filters paused"}
      </span>
    </Tooltip>
  );
}
