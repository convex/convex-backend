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

export function renderSpecialRowLabel(kind: SpecialRowKind): ReactNode {
  switch (kind) {
    case "dashboard":
      return (
        <span className="flex items-center gap-1.5">
          <DesktopIcon />
          Dashboard
        </span>
      );
    case "cloudBackup":
      return (
        <span className="flex items-center gap-1.5">
          <DownloadIcon />
          Cloud Backup Generation
        </span>
      );
    case "logStreaming":
      return (
        <span className="flex items-center gap-1.5">
          <PaperPlaneIcon />
          Log Streaming
        </span>
      );
    case "streamingExport":
      return (
        <span className="flex items-center gap-1.5">
          <UploadIcon />
          Streaming Export
        </span>
      );
    case "fileServing":
      return (
        <span className="flex items-center gap-1.5">
          <FileIcon />
          File Serving
        </span>
      );
    case "restOfFunctions":
      return (
        <span className="flex items-center gap-1.5">
          <DotsHorizontalIcon />
          All other functions
        </span>
      );
  }
}
