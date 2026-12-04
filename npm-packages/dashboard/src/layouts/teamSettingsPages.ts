import type { FC } from "react";
import {
  CounterClockwiseClockIcon,
  PieChartIcon,
  GearIcon,
  IdCardIcon,
  Link2Icon,
  PaperPlaneIcon,
  PersonIcon,
} from "@radix-ui/react-icons";
import {
  CpuChipIcon,
  CreditCardIcon,
  DocumentTextIcon,
  KeyIcon,
  LockClosedIcon,
  Squares2X2Icon,
} from "@heroicons/react/24/outline";

export type TeamSettingsPage =
  | "general"
  | "members"
  | "billing"
  | "invoices"
  | "usage"
  | "audit-log"
  | "referrals"
  | "access-tokens"
  | "agents"
  | "applications"
  | "integrations"
  | "custom-roles"
  | "team-authentication";

// Shared between the team settings sidebar and the command palette so both
// surfaces show the same icon for a page.
export const TEAM_SETTINGS_PAGE_ICONS: Record<
  TeamSettingsPage,
  FC<{ className?: string }>
> = {
  general: GearIcon,
  members: PersonIcon,
  billing: CreditCardIcon,
  invoices: DocumentTextIcon,
  usage: PieChartIcon,
  // Same icon as the deployment History page: both are audit trails.
  "audit-log": CounterClockwiseClockIcon,
  referrals: PaperPlaneIcon,
  "access-tokens": KeyIcon,
  agents: CpuChipIcon,
  applications: Link2Icon,
  integrations: Squares2X2Icon,
  "custom-roles": IdCardIcon,
  "team-authentication": LockClosedIcon,
};
