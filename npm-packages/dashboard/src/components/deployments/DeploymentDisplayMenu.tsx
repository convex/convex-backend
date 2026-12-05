import {
  DeletionStatus,
  DeletionStatusRow,
  DisplayMenu,
} from "elements/DisplayMenu";

export function DeploymentDisplayMenu({
  status,
  onStatusChange,
}: {
  status: DeletionStatus;
  onStatusChange: (status: DeletionStatus) => void;
}) {
  return (
    <DisplayMenu>
      <DeletionStatusRow
        label="Deployments"
        status={status}
        onStatusChange={onStatusChange}
      />
    </DisplayMenu>
  );
}
