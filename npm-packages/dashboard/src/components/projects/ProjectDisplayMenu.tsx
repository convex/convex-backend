import { GridIcon, ListBulletIcon } from "@radix-ui/react-icons";
import { SegmentedControl } from "@ui/SegmentedControl";
import {
  DeletionStatus,
  DeletionStatusRow,
  DisplayMenu,
  DisplayRow,
} from "elements/DisplayMenu";

export type ProjectStatus = DeletionStatus;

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
    <DisplayMenu>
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
        <DeletionStatusRow
          label="Projects"
          status={status}
          onStatusChange={onStatusChange}
        />
      )}
    </DisplayMenu>
  );
}
