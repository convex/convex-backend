import {
  CounterClockwiseClockIcon,
  DashboardIcon,
  GridIcon,
  ListBulletIcon,
  MixerHorizontalIcon,
} from "@radix-ui/react-icons";
import { DropdownButton } from "@ui/DropdownButton";
import { Popover } from "@ui/Popover";
import { SegmentedControl } from "@ui/SegmentedControl";

export type ProjectStatus = "live" | "deleted";

export function ProjectDisplayMenu({
  showAsList,
  onShowAsListChange,
  status,
  onStatusChange,
}: {
  showAsList: boolean;
  onShowAsListChange: (showAsList: boolean) => void;
  status: ProjectStatus;
  // Omitted when the member can't view deleted projects.
  onStatusChange?: (status: ProjectStatus) => void;
}) {
  return (
    <Popover
      placement="bottom-start"
      portal
      asChild
      button={({ open }) => (
        <DropdownButton
          open={open}
          icon={<MixerHorizontalIcon className="size-4" />}
          className="w-fit"
        >
          Display
        </DropdownButton>
      )}
      className="flex flex-col gap-3 p-3"
      padding={false}
    >
      <DisplayRow label="Layout">
        <SegmentedControl
          size="sm"
          options={[
            {
              value: "grid",
              label: (
                <span className="flex items-center gap-1.5">
                  <GridIcon /> Grid
                </span>
              ),
            },
            {
              value: "list",
              label: (
                <span className="flex items-center gap-1.5">
                  <ListBulletIcon /> List
                </span>
              ),
            },
          ]}
          value={showAsList ? "list" : "grid"}
          onChange={(value) => onShowAsListChange(value === "list")}
        />
      </DisplayRow>
      {onStatusChange && (
        <DisplayRow label="Projects">
          <SegmentedControl
            size="sm"
            options={[
              {
                value: "live",
                label: (
                  <span className="flex items-center gap-1.5">
                    <DashboardIcon /> Live
                  </span>
                ),
              },
              {
                value: "deleted",
                label: (
                  <span className="flex items-center gap-1.5">
                    <CounterClockwiseClockIcon /> Recently deleted
                  </span>
                ),
              },
            ]}
            value={status}
            onChange={onStatusChange}
          />
        </DisplayRow>
      )}
    </Popover>
  );
}

function DisplayRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-6">
      <span className="text-sm text-content-secondary">{label}</span>
      {children}
    </div>
  );
}
