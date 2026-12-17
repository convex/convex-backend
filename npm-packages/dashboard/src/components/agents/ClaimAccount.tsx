import Image from "next/image";
import { ChevronDownIcon, ExitIcon, PersonIcon } from "@radix-ui/react-icons";
import { Menu, MenuItem } from "@ui/Menu";
import { useProfile } from "api/profile";
import { useWorkOS } from "hooks/useWorkOS";
import { LOGOUT_PATH, logout } from "lib/logout";

/** The signed-in account, with a menu to sign in as someone else instead. */
export function ClaimAccount() {
  const { user } = useWorkOS();
  const profile = useProfile();
  if (!profile) {
    return null;
  }
  return (
    <Menu
      placement="bottom-end"
      buttonProps={{
        variant: "unstyled",
        className:
          "flex min-w-0 max-w-72 items-center gap-2.5 rounded-full py-1.5 pr-4 pl-1.5 text-left transition-colors hover:bg-background-tertiary",
        "aria-label": "Signed-in account",
        children: (
          <>
            {user?.profilePictureUrl ? (
              <Image
                src={user.profilePictureUrl}
                alt=""
                width={32}
                height={32}
                className="size-8 shrink-0 rounded-full"
              />
            ) : (
              <PersonIcon className="size-8 shrink-0 rounded-full bg-background-tertiary p-1.5 text-content-secondary" />
            )}
            <div className="flex min-w-0 grow flex-col">
              <span className="truncate text-sm font-semibold">
                {profile.name || profile.email}
              </span>
              {profile.name && (
                <span className="truncate text-xs text-content-secondary">
                  {profile.email}
                </span>
              )}
            </div>
            <ChevronDownIcon className="shrink-0 text-content-secondary" />
          </>
        ),
      }}
    >
      <MenuItem
        action={() =>
          logout(
            `${LOGOUT_PATH}&afterLogin=${encodeURIComponent("/agents/claim")}`,
          )
        }
      >
        <ExitIcon className="text-content-secondary" />
        Switch accounts
      </MenuItem>
    </Menu>
  );
}
