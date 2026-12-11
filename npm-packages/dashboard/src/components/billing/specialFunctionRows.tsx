import {
  DesktopIcon,
  DotsHorizontalIcon,
  DownloadIcon,
  FileIcon,
  PaperPlaneIcon,
  UploadIcon,
} from "@radix-ui/react-icons";
import { ReactNode } from "react";
import { REST_OF_FUNCTIONS } from "hooks/usageMetrics";

// Rows labelled by what they represent rather than by a function path.
export type SpecialRowKind =
  | "dashboard"
  | "cloudBackup"
  | "logStreaming"
  | "streamingExport"
  | "fileServing"
  | "restOfFunctions";

export function getSpecialRowKind(fn: string): SpecialRowKind | null {
  if (fn.startsWith("_system/")) return "dashboard";
  if (fn === "_system_job/cloud_backup") return "cloudBackup";
  if (fn === "_system_job/log_stream_payload") return "logStreaming";
  if (fn === "_system_job/streaming_export") return "streamingExport";
  if (fn === "_system_job/get_range") return "fileServing";
  if (fn === REST_OF_FUNCTIONS) return "restOfFunctions";
  return null;
}

export const SPECIAL_ROW_NAMES: Record<SpecialRowKind, string> = {
  dashboard: "Dashboard",
  cloudBackup: "Cloud Backup Generation",
  logStreaming: "Log Streaming",
  streamingExport: "Streaming Export",
  fileServing: "File Serving",
  restOfFunctions: "All other functions",
};

export function renderSpecialRowLabel(kind: SpecialRowKind): ReactNode {
  switch (kind) {
    case "dashboard":
      return (
        <span className="flex items-center gap-1.5">
          <DesktopIcon />
          {SPECIAL_ROW_NAMES.dashboard}
        </span>
      );
    case "cloudBackup":
      return (
        <span className="flex items-center gap-1.5">
          <DownloadIcon />
          {SPECIAL_ROW_NAMES.cloudBackup}
        </span>
      );
    case "logStreaming":
      return (
        <span className="flex items-center gap-1.5">
          <PaperPlaneIcon />
          {SPECIAL_ROW_NAMES.logStreaming}
        </span>
      );
    case "streamingExport":
      return (
        <span className="flex items-center gap-1.5">
          <UploadIcon />
          {SPECIAL_ROW_NAMES.streamingExport}
        </span>
      );
    case "fileServing":
      return (
        <span className="flex items-center gap-1.5">
          <FileIcon />
          {SPECIAL_ROW_NAMES.fileServing}
        </span>
      );
    case "restOfFunctions":
      return (
        <span className="flex items-center gap-1.5">
          <DotsHorizontalIcon />
          {SPECIAL_ROW_NAMES.restOfFunctions}
        </span>
      );
  }
}
