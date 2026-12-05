import {
  CounterClockwiseClockIcon,
  DashboardIcon,
  MixerHorizontalIcon,
} from "@radix-ui/react-icons";
import { DropdownButton } from "@ui/DropdownButton";
import { Popover } from "@ui/Popover";
import { SegmentedControl } from "@ui/SegmentedControl";

export type DeletionStatus = "live" | "deleted";

/** The "Display" button and its popover of `DisplayRow`s. */
export function DisplayMenu({ children }: { children: React.ReactNode }) {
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
      {children}
    </Popover>
  );
}

export function DisplayRow({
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

/** A row that switches a list between live and recently deleted items. */
export function DeletionStatusRow({
  label,
  status,
  onStatusChange,
}: {
  label: string;
  status: DeletionStatus;
  onStatusChange: (status: DeletionStatus) => void;
}) {
  return (
    <DisplayRow label={label}>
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
  );
}
