// eslint-disable-next-line no-restricted-imports
import { promises as fs } from "fs";
import path from "path";
import { chalkStderr } from "chalk";
import { logMessage } from "../../../bundler/log.js";
import { hashSha256 } from "../utils/hash.js";
import {
  AGENT_DOCS_END_MARKER,
  AGENT_DOCS_START_MARKER,
} from "../../codegen_templates/agentDocsPointer.js";
import { agentsMdPath, claudeMdPath } from "./paths.js";

export function isInInteractiveTerminal(): boolean {
  return process.stdin.isTTY === true;
}

export type ReadFileResult =
  | { kind: "not-found" }
  | { kind: "empty" }
  | { kind: "content"; content: string };

export async function attemptReadFile(
  filePath: string,
): Promise<ReadFileResult> {
  try {
    const content = await fs.readFile(filePath, "utf8");
    if (content.length === 0) return { kind: "empty" };
    return { kind: "content", content };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { kind: "not-found" };

    // eslint-disable-next-line no-restricted-syntax
    throw error;
  }
}

export async function readFileOrNull(filePath: string): Promise<string | null> {
  const result = await attemptReadFile(filePath);
  if (result.kind === "content") return result.content;
  if (result.kind === "empty") return "";
  if (result.kind === "not-found") return null;
  return exhaustiveCheck(result);
}

/**
 * Attempt to delete a file. Returns `true` if the file was deleted,
 * `false` if it didn't exist or the deletion failed.
 */
export async function safelyDeleteFile(filePath: string): Promise<boolean> {
  try {
    await fs.unlink(filePath);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Generic managed-section helpers
//
// Several files (AGENTS.md, CLAUDE.md) contain a Convex-managed section
// delimited by start/end markers. These helpers provide the common logic
// for injecting, stripping, and detecting those sections.
// ---------------------------------------------------------------------------

export type ManagedSectionTarget = {
  filePath: string;
  startMarker: string;
  endMarker: string;
};

export type InjectResult = {
  sectionHash: string;
  didWrite: boolean;
};

export const iife = <T>(fn: () => T): T => fn();

export type MarkedSection =
  | { kind: "none" }
  | { kind: "found"; start: number; end: number }
  | { kind: "unbalanced" };

function countOccurrences(content: string, text: string): number {
  return content.split(text).length - 1;
}

/**
 * Finds the section between `startMarker` and `endMarker`, with `end` just
 * past the end marker. Anything but one start marker followed by one end
 * marker is "unbalanced": pairing a stray or repeated marker with the wrong
 * partner would replace or delete the user's own text, so callers leave the
 * file alone instead. Both the AI files sections and the docs pointer block
 * (`agentDocsPointer.ts`) go through here.
 */
export function findMarkedSection(
  content: string,
  startMarker: string,
  endMarker: string,
): MarkedSection {
  const starts = countOccurrences(content, startMarker);
  const ends = countOccurrences(content, endMarker);
  if (starts === 0 && ends === 0) return { kind: "none" };
  const start = content.indexOf(startMarker);
  const endMarkerIdx = content.indexOf(endMarker);
  if (starts !== 1 || ends !== 1 || endMarkerIdx < start + startMarker.length)
    return { kind: "unbalanced" };
  return { kind: "found", start, end: endMarkerIdx + endMarker.length };
}

export function logUnbalancedMarkers(fileName: string, marker: string): void {
  logMessage(
    chalkStderr.yellow(
      `Left ${fileName} alone: its ${marker} markers aren't a single start and end pair. Fix them by hand and run this again.`,
    ),
  );
}

/**
 * Whether the two paths are the same file, as when CLAUDE.md is a symlink or
 * hard link to AGENTS.md (or the other way round).
 */
export async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    if ((await fs.realpath(a)) === (await fs.realpath(b))) return true;
    // As bigints, since NTFS file IDs can be past what a number holds.
    const [statA, statB] = await Promise.all([
      fs.stat(a, { bigint: true }),
      fs.stat(b, { bigint: true }),
    ]);
    return (
      statA.ino !== 0n && statA.dev === statB.dev && statA.ino === statB.ino
    );
  } catch {
    return false;
  }
}

export function contentHasAgentDocsPointer(content: string | null): boolean {
  if (content === null) return false;
  return (
    findMarkedSection(content, AGENT_DOCS_START_MARKER, AGENT_DOCS_END_MARKER)
      .kind !== "none"
  );
}

export async function fileHasAgentDocsPointer(
  filePath: string,
): Promise<boolean> {
  const content = await readFileOrNull(filePath);
  return contentHasAgentDocsPointer(content);
}

/**
 * Whether AGENTS.md or CLAUDE.md has the docs pointer block that
 * `npx convex dev` writes for coding agents (see `agentDocsPointer.ts`). It
 * replaces the AI files section in those files, so AI files leaves them
 * alone while it's there. A stray pointer marker counts too, so AI files
 * doesn't add its section next to a block someone is halfway through editing.
 */
export async function hasAgentDocsPointer(
  projectDir: string,
): Promise<boolean> {
  return (
    (await fileHasAgentDocsPointer(agentsMdPath(projectDir))) ||
    (await fileHasAgentDocsPointer(claudeMdPath(projectDir)))
  );
}

/**
 * Inject a managed section into a file. If the file already contains the
 * markers, the section between them is replaced. Otherwise the section is
 * appended (or the file is created). Only writes when content actually
 * changes, and writes nothing if the markers are unbalanced.
 */
export async function injectManagedSection(
  opts: ManagedSectionTarget & { section: string },
): Promise<InjectResult> {
  const { filePath, startMarker, endMarker, section } = opts;

  const existing = (await readFileOrNull(filePath)) ?? "";
  const found = findMarkedSection(existing, startMarker, endMarker);
  if (found.kind === "unbalanced") {
    logUnbalancedMarkers(path.basename(filePath), startMarker);
    return { sectionHash: hashSha256(section), didWrite: false };
  }

  const updated = iife(() => {
    if (found.kind === "found")
      return (
        existing.slice(0, found.start) + section + existing.slice(found.end)
      );
    if (existing.length > 0)
      return existing.trimEnd() + "\n\n" + section + "\n";

    return section + "\n";
  });

  const didWrite = updated !== existing;
  if (didWrite) await fs.writeFile(filePath, updated, "utf8");

  return { sectionHash: hashSha256(section), didWrite };
}

export type StripResult = "none" | "section" | "file";

/**
 * Remove the managed section (between start/end markers) from a file.
 * If the file is empty after removal, it is deleted.
 *
 * Returns `"none"` if the file doesn't exist or has no markers (or
 * unbalanced ones), `"section"` if the section was stripped, or `"file"` if
 * the entire file was deleted.
 */
export async function attemptToStripManagedSection(
  opts: ManagedSectionTarget,
): Promise<StripResult> {
  const { filePath, startMarker, endMarker } = opts;

  const content = await readFileOrNull(filePath);
  if (content === null) return "none";

  const found = findMarkedSection(content, startMarker, endMarker);
  if (found.kind === "none") return "none";
  if (found.kind === "unbalanced") {
    logUnbalancedMarkers(path.basename(filePath), startMarker);
    return "none";
  }
  // A docs pointer marker inside this section means the two blocks cross:
  // cutting it would take that marker, and the text between them, with it.
  const section = content.slice(found.start, found.end);
  if (
    section.includes(AGENT_DOCS_START_MARKER) ||
    section.includes(AGENT_DOCS_END_MARKER)
  ) {
    logUnbalancedMarkers(path.basename(filePath), AGENT_DOCS_START_MARKER);
    return "none";
  }

  const before = content.slice(0, found.start).trimEnd();
  const after = content.slice(found.end).trimStart();
  const updated = [before, after].filter(Boolean).join("\n\n");

  if (!updated.trim()) {
    await safelyDeleteFile(filePath);
    return "file";
  }

  await fs.writeFile(filePath, updated + "\n", "utf8");
  return "section";
}

export function exhaustiveCheck(_param: never): never {
  // eslint-disable-next-line no-restricted-syntax
  throw new Error("Internal error: exhaustive check failed.");
}

export async function attemptToRemoveMarkdownSection({
  projectDir,
  strip,
  fileName,
}: {
  projectDir: string;
  strip: (dir: string) => Promise<StripResult>;
  fileName: string;
}): Promise<boolean> {
  const result = await strip(projectDir);

  if (result === "section") {
    logMessage(
      `${chalkStderr.green("✔")} Removed Convex section from ${fileName}.`,
    );
    return true;
  }

  if (result === "file") {
    logMessage(`${chalkStderr.green("✔")} Deleted ${fileName}.`);
    return true;
  }

  if (result === "none") return false;

  return exhaustiveCheck(result);
}

/**
 * Check whether a file contains a managed section (both markers present).
 */
export async function hasManagedSection(
  opts: ManagedSectionTarget,
): Promise<boolean> {
  const content = await readFileOrNull(opts.filePath);
  return (
    content !== null &&
    content.includes(opts.startMarker) &&
    content.includes(opts.endMarker)
  );
}
