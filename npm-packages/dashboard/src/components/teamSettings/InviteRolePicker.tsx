import { ChevronDownIcon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { cn } from "@ui/cn";
import { Link } from "@ui/Link";
import { Popover } from "@ui/Popover";
import sortBy from "lodash/sortBy";
import { useState } from "react";
import { PickerList } from "@common/elements/PickerList";
import type { CustomRoleResponse } from "@convex-dev/platform/managementApi";

export type InviteRole =
  | { role: "admin" | "developer" }
  | { role: "custom"; customRoleIds: number[] };

const BUILT_IN_ROLES = [
  { role: "admin", label: "Admin" },
  { role: "developer", label: "Developer" },
] as const;

/**
 * Picks Admin, Developer, or Custom, with custom roles in a second view.
 * Unchecking the last custom role falls back to Developer.
 */
export function InviteRolePicker({
  label,
  value,
  onChange,
  disabled = false,
  customRoles,
  customRolesLoading = false,
  customRolesDisabledReason,
  teamSlug,
}: {
  label: string;
  value: InviteRole;
  onChange: (value: InviteRole) => void;
  disabled?: boolean;
  customRoles: CustomRoleResponse[];
  customRolesLoading?: boolean;
  customRolesDisabledReason?: string;
  teamSlug: string;
}) {
  const sortedCustomRoles = sortBy(customRoles, (r) => r.name.toLowerCase());
  const selectedIds = value.role === "custom" ? value.customRoleIds : [];
  const selectedNames = sortedCustomRoles
    .filter((r) => selectedIds.includes(r.id))
    .map((r) => r.name);
  const summary =
    value.role !== "custom"
      ? BUILT_IN_ROLES.find((r) => r.role === value.role)!.label
      : selectedNames.length > 1
        ? `${selectedNames[0]} +${selectedNames.length - 1}`
        : (selectedNames[0] ?? "Custom");

  return (
    <Popover
      placement="bottom-end"
      offset={[0, 4]}
      padding={false}
      portal
      className="w-64"
      asChild
      button={({ open }) => (
        <Button
          variant="unstyled"
          aria-label={`${label}: ${summary}`}
          disabled={disabled}
          title={
            selectedNames.length > 1 ? selectedNames.join(", ") : undefined
          }
          className={cn(
            "flex h-[34px] w-32 shrink-0 cursor-pointer items-center gap-1 rounded-md border bg-background-secondary px-2 text-left text-sm hover:bg-background-hover sm:w-40",
            "focus-visible:border-border-selected focus-visible:outline-hidden",
            "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-background-secondary",
            open && "border-border-selected",
          )}
        >
          <span className="grow truncate text-content-primary">{summary}</span>
          <ChevronDownIcon className="shrink-0 text-content-secondary" />
        </Button>
      )}
    >
      {({ close }) => (
        <RolePickerPanel
          value={value}
          onChange={onChange}
          close={close}
          customRoles={sortedCustomRoles}
          customRolesLoading={customRolesLoading}
          customRolesDisabledReason={customRolesDisabledReason}
          teamSlug={teamSlug}
        />
      )}
    </Popover>
  );
}

// Mounted on each open, so a custom value reopens on its custom roles unless
// they can't be picked.
function RolePickerPanel({
  value,
  onChange,
  close,
  customRoles,
  customRolesLoading,
  customRolesDisabledReason,
  teamSlug,
}: {
  value: InviteRole;
  onChange: (value: InviteRole) => void;
  close: () => void;
  customRoles: CustomRoleResponse[];
  customRolesLoading: boolean;
  customRolesDisabledReason?: string;
  teamSlug: string;
}) {
  const [view, setView] = useState<"roles" | "custom">(
    value.role === "custom" && customRolesDisabledReason === undefined
      ? "custom"
      : "roles",
  );
  const selectedIds = value.role === "custom" ? value.customRoleIds : [];

  const toggleCustomRole = (id: number) => {
    const customRoleIds = selectedIds.includes(id)
      ? selectedIds.filter((selected) => selected !== id)
      : [...selectedIds, id];
    onChange(
      customRoleIds.length === 0
        ? { role: "developer" }
        : { role: "custom", customRoleIds },
    );
  };

  if (view === "roles") {
    return (
      <PickerList
        label="Role"
        onClose={close}
        items={[
          ...BUILT_IN_ROLES.map(({ role, label }) => ({
            key: role,
            label,
            selected: value.role === role,
            onSelect: () => {
              onChange({ role });
              close();
            },
          })),
          {
            key: "custom",
            label: "Custom",
            selected: value.role === "custom",
            hasSubmenu: true,
            disabled: customRolesDisabledReason !== undefined,
            tip: customRolesDisabledReason,
            onSelect: () => setView("custom"),
          },
        ]}
        footer={
          <Link
            href="https://docs.convex.dev/dashboard/teams#roles-and-permissions"
            target="_blank"
          >
            Learn about team roles
          </Link>
        }
      />
    );
  }

  return (
    <PickerList
      label="Custom roles"
      searchPlaceholder="Search custom roles..."
      onClose={close}
      onBack={() => setView("roles")}
      multiple
      isLoading={customRolesLoading}
      emptyMessage={
        customRoles.length === 0 ? (
          <>
            This team has no custom roles yet.{" "}
            <Link href={`/t/${teamSlug}/settings/custom-roles`}>
              Create one
            </Link>
          </>
        ) : undefined
      }
      items={customRoles.map((customRole) => ({
        key: customRole.id.toString(),
        label: customRole.name,
        selected: selectedIds.includes(customRole.id),
        onSelect: () => toggleCustomRole(customRole.id),
      }))}
      footer={
        <div className="flex justify-end">
          <Button size="xs" onClick={close}>
            Done
          </Button>
        </div>
      }
    />
  );
}
