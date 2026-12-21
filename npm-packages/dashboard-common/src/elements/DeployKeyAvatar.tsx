import { KeyIcon } from "@heroicons/react/24/outline";

export function DeployKeyAvatar() {
  return (
    <div
      aria-hidden
      className="flex size-7 items-center justify-center rounded-full border bg-background-tertiary"
    >
      <KeyIcon className="size-4 text-content-secondary" />
    </div>
  );
}
