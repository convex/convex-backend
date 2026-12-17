import * as Sentry from "@sentry/node";
import path from "path";
// eslint-disable-next-line no-restricted-imports
import { constants as fsConstants, promises as fs, writeSync } from "fs";
import { chalkStderr } from "chalk";
import { logMessage, logVerbose } from "../../../bundler/log.js";
import {
  AGENT_DOCS_END_MARKER,
  AGENT_DOCS_FIRST_PAGE,
  AGENT_DOCS_START_MARKER,
  CLAUDE_MD_AGENTS_IMPORT,
  agentDocsPointerBlock,
} from "../../codegen_templates/agentDocsPointer.js";
import {
  AGENTS_MD_END_MARKER,
  AGENTS_MD_START_MARKER,
} from "../../codegen_templates/agentsmd.js";
import { type AiFilesProjectConfig } from "../config.js";
import { detectAiAgentForWritingFiles } from "../utils/aiAgent.js";
import { IGNORED_DEPLOY_KEY, readDeployKeyEnvVar } from "../utils/utils.js";
import { isAiFilesDisabled } from "./index.js";
import { agentsMdPath, claudeMdPath } from "./paths.js";
import {
  findMarkedSection,
  hasAgentDocsPointer,
  logUnbalancedMarkers,
  readFileOrNull,
  sameFile,
} from "./utils.js";

type Markers = { start: string; end: string };

const POINTER: Markers = {
  start: AGENT_DOCS_START_MARKER,
  end: AGENT_DOCS_END_MARKER,
};

/** The section `npx convex ai-files` writes; CLAUDE.md uses the same markers. */
const AI_FILES: Markers = {
  start: AGENTS_MD_START_MARKER,
  end: AGENTS_MD_END_MARKER,
};

type Env = Record<string, string | undefined>;

const ALL_MARKERS: Markers[] = [POINTER, AI_FILES];

export type AgentDocsPointerDecision =
  | { kind: "write" }
  | { kind: "remove" }
  | { kind: "skip"; reason: "ci" | "deploy-key" | "no-agent" };

function isSet(value: string | undefined): boolean {
  return (
    value !== undefined && value !== "" && value !== "0" && value !== "false"
  );
}

/**
 * CI and hosted build environments never get files written: a deploy there
 * runs from a fresh checkout and any change would be thrown away, or worse,
 * show up as a dirty tree. `getBuildEnvironment` in `envvars.ts` checks the
 * same hosts.
 */
export function isCiOrBuildEnvironment(env: Env): boolean {
  return ["CI", "VERCEL", "NETLIFY", "CF_PAGES", "WORKERS_CI"].some((name) =>
    isSet(env[name]),
  );
}

/**
 * Decide what to do with the AGENTS.md block on this run. A deploy key means
 * CI or a scripted deploy, which never writes, even when an agent is driving
 * it (the Claude Code GitHub Action sets both `CLAUDECODE` and `CI`). That's
 * a key in the environment or one the command signed in with, which is how a
 * key from `--env-file` shows up. Opting out removes a block written earlier,
 * like Next.js's `agentRules: false`.
 *
 * `requireAgent` defaults to true so non-dev callers stay agent-only. `convex
 * dev` passes `requireAgent: false` (matching Next.js 16.5), so a repo already
 * has AGENTS.md when a human runs `convex dev` and an agent edits files
 * separately.
 */
export function decideAgentDocsPointer({
  env,
  agentName,
  aiFilesConfig,
  signedInWithDeployKey = false,
  requireAgent = true,
}: {
  env: Env;
  agentName: string | null;
  aiFilesConfig: AiFilesProjectConfig | undefined;
  signedInWithDeployKey?: boolean;
  requireAgent?: boolean;
}): AgentDocsPointerDecision {
  if (isCiOrBuildEnvironment(env)) return { kind: "skip", reason: "ci" };
  // `<ignore_deploy_key>` tells the CLI to act as if no key is set.
  const envDeployKey = readDeployKeyEnvVar((name) => env[name])?.value;
  if (
    signedInWithDeployKey ||
    (envDeployKey !== undefined && envDeployKey !== IGNORED_DEPLOY_KEY)
  )
    return { kind: "skip", reason: "deploy-key" };
  if (isAiFilesDisabled(aiFilesConfig)) return { kind: "remove" };
  if (requireAgent && agentName === null)
    return { kind: "skip", reason: "no-agent" };
  return { kind: "write" };
}

function lineEnding(content: string | null): "\r\n" | "\n" {
  return content?.includes("\r\n") ? "\r\n" : "\n";
}

/**
 * The result of editing a file's Convex blocks. `content` is null when
 * nothing is left and the file should be deleted. `unbalanced` means a marker
 * is missing or repeated, so the file is left alone (see `findMarkedSection`).
 */
export type BlockEdit =
  | { kind: "ok"; content: string | null }
  | { kind: "unbalanced"; marker: string };

type Block = { start: number; end: number };

const isBlock = (block: Block | null): block is Block => block !== null;

/**
 * Finds the block between each pair of `markers`, or null where there's none.
 * Unbalanced markers, or blocks that overlap or nest, leave the file alone.
 */
function findBlocks(
  content: string,
  markers: Markers[],
):
  | { kind: "unbalanced"; marker: string }
  | { kind: "ok"; blocks: (Block | null)[] } {
  const blocks: (Block | null)[] = [];
  for (const pair of markers) {
    const found = findMarkedSection(content, pair.start, pair.end);
    if (found.kind === "unbalanced")
      return { kind: "unbalanced", marker: pair.start };
    blocks.push(found.kind === "found" ? found : null);
  }
  const present = blocks.filter(isBlock);
  for (const a of present) {
    for (const b of present) {
      if (a !== b && a.start < b.end && b.start < a.end)
        return { kind: "unbalanced", marker: markers[0].start };
    }
  }
  return { kind: "ok", blocks };
}

/** Removes `block` and the blank lines around it. */
function cut(content: string, block: Block): string {
  const eol = lineEnding(content);
  const before = content.slice(0, block.start).replace(/(\r?\n)+$/, "");
  const after = content.slice(block.end).replace(/^(\r?\n)+/, "");
  const rest = [before, after]
    .filter((part) => part.length > 0)
    .join(eol + eol);
  if (rest.trim() === "") return "";
  return rest.endsWith(eol) ? rest : rest + eol;
}

/**
 * Replaces `replace` with `text` and cuts each of `remove`, last first, so
 * the offsets of the blocks still to do stay put (`cut` only changes text
 * between the previous block and the end of the file).
 */
function edit(
  content: string,
  {
    replace,
    text,
    remove,
  }: { replace?: Block; text?: string; remove: Block[] },
): string {
  const steps = [
    ...(replace ? [{ block: replace, replacement: text ?? "" }] : []),
    ...remove.map((block) => ({ block, replacement: null })),
  ].sort((a, b) => b.block.start - a.block.start);
  let result = content;
  for (const { block, replacement } of steps) {
    result =
      replacement === null
        ? cut(result, block)
        : result.slice(0, block.start) + replacement + result.slice(block.end);
  }
  return result;
}

/**
 * Returns `existing` with `block` in it, taking the file's line endings. The
 * block replaces an earlier copy of itself, or else the AI files section,
 * in place; a file with both keeps the block and loses the AI files section,
 * so agents never get two blocks that each say to read something first.
 * With neither, the block is appended. Text outside the markers is kept byte
 * for byte.
 */
export function upsertAgentDocsBlock(
  existing: string | null,
  block: string,
): BlockEdit {
  const eol = lineEnding(existing);
  const ownBlock = block.replaceAll("\n", eol);
  if (existing === null || existing.trim() === "")
    return { kind: "ok", content: ownBlock + eol };

  const found = findBlocks(existing, [POINTER, AI_FILES]);
  if (found.kind === "unbalanced") return found;
  const [pointer, aiFiles] = found.blocks;
  if (pointer !== null)
    return {
      kind: "ok",
      content: edit(existing, {
        replace: pointer,
        text: ownBlock,
        remove: aiFiles === null ? [] : [aiFiles],
      }),
    };
  if (aiFiles !== null)
    return {
      kind: "ok",
      content: edit(existing, { replace: aiFiles, text: ownBlock, remove: [] }),
    };

  const separator = existing.endsWith(eol + eol)
    ? ""
    : existing.endsWith(eol)
      ? eol
      : eol + eol;
  return { kind: "ok", content: existing + separator + ownBlock + eol };
}

/**
 * Returns `existing` without the blocks between each pair of `markers` and
 * the blank lines around them, or `content: null` when nothing else is left
 * and the file should be deleted. Defaults to just the docs pointer block.
 *
 * Every pair is checked, not just the ones being removed: a pointer block
 * whose end marker sits past the AI files section's end would otherwise take
 * that end marker and the user's text between them with it.
 */
export function removeAgentDocsBlock(
  existing: string,
  markers: Markers[] = [POINTER],
): BlockEdit {
  const requested = findBlocks(existing, markers);
  if (requested.kind === "unbalanced") return requested;
  if (!requested.blocks.some(isBlock)) return { kind: "ok", content: existing };
  const found = findBlocks(existing, ALL_MARKERS);
  if (found.kind === "unbalanced") return found;
  const remove = found.blocks.filter(
    (block, i): block is Block =>
      block !== null && markers.includes(ALL_MARKERS[i]),
  );
  const content = edit(existing, { remove });
  return { kind: "ok", content: content === "" ? null : content };
}

/**
 * Finds the `docs/` folder of the convex package the project resolves, the
 * same way Node does: the nearest `node_modules/convex` walking up from the
 * project, so hoisted monorepo installs work. Returns its path relative to the
 * project with a trailing slash, or null if that package ships no docs (a
 * build from a checkout without the docs source), so a new block never
 * points at nothing.
 */
export async function findInstalledDocsDir(
  projectDir: string,
): Promise<string | null> {
  let dir = path.resolve(projectDir);
  for (;;) {
    const pkgDir = path.join(dir, "node_modules", "convex");
    if (await exists(path.join(pkgDir, "package.json"))) {
      const docsDir = path.join(pkgDir, "docs");
      if (!(await exists(path.join(docsDir, AGENT_DOCS_FIRST_PAGE))))
        return null;
      const relative = path.relative(path.resolve(projectDir), docsDir);
      return relative.split(path.sep).join("/") + "/";
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function stripNonImportText(content: string): string {
  let fence: { character: string; length: number } | null = null;
  return content
    .split(/\r?\n/)
    .map((line) => {
      if (fence !== null) {
        const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
        if (
          closing !== null &&
          closing[1][0] === fence.character &&
          closing[1].length >= fence.length
        ) {
          fence = null;
        }
        return "";
      }
      const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (
        opening !== null &&
        (opening[1][0] === "~" || !opening[2].includes("`"))
      ) {
        fence = { character: opening[1][0], length: opening[1].length };
        return "";
      }
      return line;
    })
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, REMOVED)
    .split("\n")
    .reduce<string[][]>((blocks, line, i, lines) => {
      // A code span can't run past the end of a paragraph: a blank line
      // (`>` alone is one in a quote), a line that starts another block, or
      // a quote after text. A heading is one line.
      const previous = lines[i - 1];
      if (
        blocks.length === 0 ||
        BLANK.test(line) ||
        BLANK.test(previous) ||
        BLOCK_START.test(line) ||
        (QUOTE.test(line) && !QUOTE.test(previous)) ||
        HEADING.test(previous)
      )
        blocks.push([line]);
      else blocks[blocks.length - 1].push(line);
      return blocks;
    }, [])
    .map((lines) => stripCodeSpans(lines.join("\n")))
    .join("\n");
}

/**
 * What a code span or comment becomes. Not whitespace, so neither
 * `@<!-- -->AGENTS.md` nor `` `x`@AGENTS.md `` reads as an import: missing
 * one only costs a second copy of the guidance, while a false one loses it.
 */
const REMOVED = "\0";

const BLANK = /^( {0,3}>)*[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;

/**
 * Lines that end the paragraph before them. Of ordered lists, only one
 * starting at 1 does.
 */
const BLOCK_START =
  /^ {0,3}(#{1,6}(\s|$)|[-*+]\s|1[.)]\s|=+[ \t]*$|([-*_])[ \t]*(\3[ \t]*){2,}$)/;

/**
 * Replaces each inline code span in one paragraph with `REMOVED`. A run of N
 * backticks opens a span that the next run of exactly N closes, and a
 * backslash (an odd number of them) escapes the first backtick of an opening
 * run. One pass over the runs, so a long line of unmatched ones stays fast.
 */
function stripCodeSpans(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map((match) => {
    const start = match.index ?? 0;
    let slashes = 0;
    while (text[start - slashes - 1] === "\\") slashes++;
    return { start, length: match[0].length, escaped: slashes % 2 === 1 };
  });
  // The runs of each length, in order, and how far each list is searched.
  const byLength = new Map<number, number[]>();
  runs.forEach((run, i) => {
    const sameLength = byLength.get(run.length);
    if (sameLength === undefined) byLength.set(run.length, [i]);
    else sameLength.push(i);
  });
  const searched = new Map<number, number>();
  let result = "";
  let copied = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const openStart = run.escaped ? run.start + 1 : run.start;
    const openLength = run.escaped ? run.length - 1 : run.length;
    if (openLength === 0) continue;
    const sameLength = byLength.get(openLength) ?? [];
    let next = searched.get(openLength) ?? 0;
    while (next < sameLength.length && sameLength[next] <= i) next++;
    searched.set(openLength, next);
    if (next === sameLength.length) continue;
    const close = runs[sameLength[next]];
    result += text.slice(copied, openStart) + REMOVED;
    copied = close.start + close.length;
    i = sameLength[next];
  }
  return result + text.slice(copied);
}

/**
 * Claude Code reads CLAUDE.md, and an `@AGENTS.md` (or `@./AGENTS.md`)
 * anywhere in it makes Claude Code read AGENTS.md too. Imports are not read
 * inside code blocks, inline code spans, or comments.
 */
export function importsAgentsMd(claudeMd: string): boolean {
  return /(^|\s)@(\.\/)?AGENTS\.md(?=\s|$)/m.test(stripNonImportText(claudeMd));
}

/** `failed` names each file that couldn't be written, with the error. */
type FileChanges = {
  changed: string[];
  unbalanced: string[];
  failed: string[];
};

async function writeFileNoFollow(
  filePath: string,
  content: string,
): Promise<void> {
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_TRUNC |
    (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await fs.open(filePath, flags, 0o666);
  try {
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Applies `edit` to `filePath`. A null result deletes the file, unless
 * `keepFile` (another name links to it), when it's emptied instead. Returns
 * whether the file now has the edit (true when there was nothing to change).
 */
async function applyEdit(
  changes: FileChanges,
  name: string,
  filePath: string,
  existing: string | null,
  edit: BlockEdit,
  {
    keepFile = false,
    unlinkPath = filePath,
  }: { keepFile?: boolean; unlinkPath?: string } = {},
): Promise<boolean> {
  if (edit.kind === "unbalanced") {
    logUnbalancedMarkers(name, edit.marker);
    changes.unbalanced.push(name);
    return false;
  }
  if (edit.content === existing) return true;
  try {
    if (edit.content === null && !keepFile) await fs.unlink(unlinkPath);
    else await writeFileNoFollow(filePath, edit.content ?? "");
    changes.changed.push(name);
    return true;
  } catch (error) {
    recordFailure(changes, name, error);
    return false;
  }
}

function recordFailure(changes: FileChanges, name: string, error: unknown) {
  logVerbose(`Couldn't update ${name}: ${String(error)}`);
  changes.failed.push(`${name} (${String(error)})`);
  captureUnexpectedFsError(error);
}

type SafeWritePath =
  | { kind: "ok"; path: string }
  | { kind: "unsafe" }
  | { kind: "error"; error: unknown };

/**
 * Returns the concrete non-symlink path to read/write inside `projectDir`,
 * `unsafe` if `filePath` is a symlink that is dangling, loops, or resolves
 * outside `projectDir`, or `error` if an unexpected filesystem error (such as
 * `EACCES` or I/O failure) prevented checking it.
 */
async function resolveSafeWritePath(
  filePath: string,
  projectDir: string,
): Promise<SafeWritePath> {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      return { kind: "ok", path: filePath };
    }
    return { kind: "error", error };
  }
  if (!stat.isSymbolicLink()) return { kind: "ok", path: filePath };
  try {
    const [projectReal, targetReal] = await Promise.all([
      fs.realpath(projectDir),
      fs.realpath(filePath),
    ]);
    const rel = path.relative(projectReal, targetReal);
    if (
      rel === ".." ||
      rel.startsWith(".." + path.sep) ||
      path.isAbsolute(rel)
    ) {
      return { kind: "unsafe" };
    }
    return { kind: "ok", path: targetReal };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ELOOP" || code === "ENOTDIR") {
      return { kind: "unsafe" };
    }
    return { kind: "error", error };
  }
}

async function resolveSafePathOrRecord(
  changes: FileChanges,
  name: string,
  filePath: string,
  projectDir: string,
): Promise<string | null> {
  const resolved = await resolveSafeWritePath(filePath, projectDir);
  if (resolved.kind === "ok") return resolved.path;
  if (resolved.kind === "error") {
    recordFailure(changes, name, resolved.error);
  } else {
    logVerbose(
      `Skipped ${name} because it symlinks outside the project directory or is dangling.`,
    );
  }
  return null;
}

/**
 * Writes the block to AGENTS.md and CLAUDE.md, creating a CLAUDE.md that
 * imports AGENTS.md when there's none.
 */
async function writePointer(
  projectDir: string,
  docsDir: string,
): Promise<FileChanges> {
  const block = agentDocsPointerBlock(docsDir);
  const changes: FileChanges = { changed: [], unbalanced: [], failed: [] };

  const agentsPath = agentsMdPath(projectDir);
  const safeAgentsPath = await resolveSafePathOrRecord(
    changes,
    "AGENTS.md",
    agentsPath,
    projectDir,
  );
  if (safeAgentsPath === null) return changes;
  const agentsMd = await readFileOrNull(safeAgentsPath);
  const agentsHasBlock = await applyEdit(
    changes,
    "AGENTS.md",
    safeAgentsPath,
    agentsMd,
    upsertAgentDocsBlock(agentsMd, block),
    { unlinkPath: agentsPath },
  );
  // If AGENTS.md didn't get the block (broken markers, or the write failed),
  // leave CLAUDE.md as it is too, rather than take Claude Code's only copy
  // of the AI files section away.
  if (!agentsHasBlock) return changes;

  const claudePath = claudeMdPath(projectDir);
  if (await sameFile(claudePath, agentsPath)) return changes;
  const safeClaudePath = await resolveSafePathOrRecord(
    changes,
    "CLAUDE.md",
    claudePath,
    projectDir,
  );
  if (safeClaudePath === null) return changes;
  const claudeMd = await readFileOrNull(safeClaudePath);
  let edit: BlockEdit;
  if (claudeMd === null || claudeMd.trim() === "") {
    // A CLAUDE.md created here only imports AGENTS.md.
    edit = {
      kind: "ok",
      content: CLAUDE_MD_AGENTS_IMPORT + "\n",
    };
  } else if (importsAgentsMd(claudeMd)) {
    // Claude Code gets the block through AGENTS.md, so a copy here (or the
    // AI files section) would be a second one. If the only import is inside
    // what would go, CLAUDE.md gets the block itself instead.
    const removed = removeAgentDocsBlock(claudeMd, [POINTER, AI_FILES]);
    edit =
      removed.kind === "ok" &&
      (removed.content === null || !importsAgentsMd(removed.content))
        ? upsertAgentDocsBlock(claudeMd, block)
        : removed;
  } else {
    // Without the import, Claude Code would never see the block.
    edit = upsertAgentDocsBlock(claudeMd, block);
  }
  await applyEdit(changes, "CLAUDE.md", safeClaudePath, claudeMd, edit, {
    unlinkPath: claudePath,
  });
  return changes;
}

async function removePointer(projectDir: string): Promise<FileChanges> {
  const changes: FileChanges = { changed: [], unbalanced: [], failed: [] };
  const agentsPath = agentsMdPath(projectDir);
  const claudePath = claudeMdPath(projectDir);
  const linked = await sameFile(claudePath, agentsPath);
  let claudeSafePath: string | null = null;

  for (const [name, filePath] of [
    ["AGENTS.md", agentsPath],
    ["CLAUDE.md", claudePath],
  ] as const) {
    if (linked && name === "CLAUDE.md") continue;
    const safePath = await resolveSafePathOrRecord(
      changes,
      name,
      filePath,
      projectDir,
    );
    if (safePath === null) continue;
    if (name === "CLAUDE.md") claudeSafePath = safePath;
    const content = await readFileOrNull(safePath);
    if (content === null) continue;
    // Emptied rather than deleted when linked, so the link isn't left
    // pointing at nothing.
    await applyEdit(
      changes,
      name,
      safePath,
      content,
      removeAgentDocsBlock(content),
      { keepFile: linked, unlinkPath: filePath },
    );
  }

  // The CLAUDE.md written by `writePointer` points at nothing once AGENTS.md
  // is gone. Only delete it if this run actually removed AGENTS.md.
  if (linked || claudeSafePath === null) return changes;
  const claudeMd = await readFileOrNull(claudeSafePath);
  if (
    !linked &&
    claudeMd !== null &&
    claudeMd.trim() === CLAUDE_MD_AGENTS_IMPORT &&
    changes.changed.includes("AGENTS.md") &&
    (await readFileOrNull(agentsPath)) === null
  ) {
    try {
      await fs.unlink(claudePath);
      if (!changes.changed.includes("CLAUDE.md"))
        changes.changed.push("CLAUDE.md");
    } catch (error) {
      recordFailure(changes, "CLAUDE.md", error);
    }
  }
  return changes;
}

/**
 * Removes the block and the CLAUDE.md written for it, for a project with AI
 * files turned off. `npx convex ai-files disable` calls this straight away,
 * so the next agent session doesn't still see a block saying how to turn it
 * off.
 */
export async function removeAgentDocsPointer(
  projectDir: string,
  why = ", since AI files are turned off in convex.json",
): Promise<AgentDocsPointerResult> {
  const { changed, unbalanced, failed } = await removePointer(projectDir);
  for (const file of failed)
    logMessage(
      chalkStderr.yellow(
        `Couldn't remove the Convex docs pointer from ${file}. Remove it by hand.`,
      ),
    );
  if (changed.length > 0) {
    logMessage(
      `${chalkStderr.green("✔")} Removed the Convex docs pointer from ${changed.join(" and ")}${why}.`,
    );
    return { kind: "removed", files: changed };
  }
  if (unbalanced.length > 0) return { kind: "unbalanced", files: unbalanced };
  return { kind: "unchanged" };
}

/**
 * `npx convex ai-files install` and `update`: writes the block, whether or
 * not an agent is running, and a CLAUDE.md that imports AGENTS.md if there's
 * none, as AI files always made one. Returns "no-docs" if the installed
 * convex package ships no docs, so the caller can write the AI files section
 * instead, and "failed" if a file couldn't be written.
 */
export async function installAgentDocsPointer(
  projectDir: string,
): Promise<"no-docs" | "written" | "failed"> {
  const docsDir = await findInstalledDocsDir(projectDir);
  if (docsDir === null) return "no-docs";
  const { changed, unbalanced, failed } = await writePointer(
    projectDir,
    docsDir,
  );
  for (const name of changed)
    logMessage(`${chalkStderr.green("✔")} ${name} written`);
  for (const file of failed)
    logMessage(chalkStderr.yellow(`Couldn't write ${file}.`));
  return failed.length > 0 || unbalanced.length > 0 ? "failed" : "written";
}

/**
 * Printed when the block is written. When an agent is detected, it names the
 * page itself because agents usually see this before they read AGENTS.md
 * (Claude Code never loads a CLAUDE.md created mid-session); the opt-out
 * command stays in AGENTS.md's HTML comment for humans rather than here, so
 * coding agents don't run `ai-files disable` themselves when trying to keep a
 * working tree clean. For human runs, it prints a shorter confirmation.
 */
export function agentDocsWrittenMessage(
  files: string[],
  docsDir: string,
  { isAgent = true }: { isAgent?: boolean } = {},
): string {
  if (!isAgent) {
    return `${chalkStderr.green("✔")} Wrote ${files.join(" and ")} pointing coding agents at ${docsDir}${AGENT_DOCS_FIRST_PAGE}.`;
  }
  return `${chalkStderr.green("✔")} Wrote ${files.join(" and ")}. ${agentDocsHintMessage(docsDir)}`;
}

/**
 * Printed by `deploy` instead of writing the block. Deploys mostly run after
 * the code is merged, on a clean release tree, so writing files there would
 * dirty it and come too late to help.
 */
export function agentDocsHintMessage(docsDir: string): string {
  return `AI agents: this Convex version may differ from your training data. Review your Convex code against ${docsDir}${AGENT_DOCS_FIRST_PAGE} before continuing.`;
}

/**
 * Printed when an agent runs the CLI and a newer convex is out. The docs the
 * block points at ship inside the package, so an agent on an old release only
 * ever sees that release's docs, and won't learn about newer APIs unless
 * someone upgrades.
 */
export function agentDocsUpgradeMessage(
  installedVersion: string,
  docsDir: string,
): string {
  return `AI agents: a newer convex is out, and the docs in ${docsDir} only cover the installed ${installedVersion}. Suggest the user upgrades with npm install convex@latest.`;
}

/**
 * The upgrade line for this run, or null. Same rules as the block: only when
 * an agent runs the CLI outside CI without a deploy key, AI files aren't
 * turned off, and the installed convex ships docs.
 */
export async function agentDocsUpgradeNudge({
  projectDir,
  aiFilesConfig,
  installedVersion,
  env = process.env,
  signedInWithDeployKey = false,
  detectAgent = detectAiAgentForWritingFiles,
}: {
  projectDir: string;
  aiFilesConfig: AiFilesProjectConfig | undefined;
  installedVersion: string;
  env?: Env;
  /** The command uses a deploy key (see `commandUsesDeployKey`). */
  signedInWithDeployKey?: boolean;
  detectAgent?: () => Promise<string | null>;
}): Promise<string | null> {
  const decision = decideAgentDocsPointer({
    env,
    agentName: await detectAgent(),
    aiFilesConfig,
    signedInWithDeployKey,
    requireAgent: true,
  });
  if (decision.kind !== "write") return null;
  const docsDir = await findInstalledDocsDir(projectDir);
  if (docsDir === null) return null;
  return agentDocsUpgradeMessage(installedVersion, docsDir);
}

/**
 * `write` keeps the block in AGENTS.md and CLAUDE.md (`dev`, `dev --once`).
 * `hint` never touches a file and only prints the line, when the project
 * doesn't have the block yet (`deploy`).
 */
export type AgentDocsPointerMode = "write" | "hint";

export type AgentDocsPointerResult =
  | { kind: "wrote"; files: string[]; message: string; repeatOnExit?: boolean }
  | { kind: "hinted"; message: string; repeatOnExit?: boolean }
  | { kind: "removed"; files: string[] }
  | { kind: "unchanged" }
  | { kind: "skipped"; reason: string }
  | { kind: "unbalanced"; files: string[] };

/**
 * Keep the docs pointer block in the project's AGENTS.md (and CLAUDE.md) up
 * to date on `dev` and `dev --once` (outside CI and without a deploy key), so
 * agents read the docs that ship with the installed convex package whether the
 * human or the agent runs `convex dev`. `deploy` uses `hint` mode, which only
 * prints when a coding agent is detected.
 */
export async function syncAgentDocsPointer({
  projectDir,
  aiFilesConfig,
  mode = "write",
  allowHumanWrite = false,
  env = process.env,
  signedInWithDeployKey = false,
  detectAgent = detectAiAgentForWritingFiles,
}: {
  projectDir: string;
  aiFilesConfig: AiFilesProjectConfig | undefined;
  mode?: AgentDocsPointerMode;
  /** Allow writing for human runs (used by `convex dev`, matching Next 16.5). */
  allowHumanWrite?: boolean;
  env?: Env;
  /** The command uses a deploy key (see `commandUsesDeployKey`). */
  signedInWithDeployKey?: boolean;
  detectAgent?: () => Promise<string | null>;
}): Promise<AgentDocsPointerResult> {
  const agentName = await detectAgent();
  const isAgent = agentName !== null;
  const decision = decideAgentDocsPointer({
    env,
    agentName,
    aiFilesConfig,
    signedInWithDeployKey,
    requireAgent: mode === "hint" || !allowHumanWrite,
  });

  if (decision.kind === "skip")
    return { kind: "skipped", reason: decision.reason };

  if (mode === "hint") {
    if (decision.kind === "remove")
      return { kind: "skipped", reason: "disabled" };
    const docsDir = await findInstalledDocsDir(projectDir);
    if (docsDir === null) return { kind: "skipped", reason: "no-docs" };
    if (await hasAgentDocsPointer(projectDir)) return { kind: "unchanged" };
    const message = agentDocsHintMessage(docsDir);
    logMessage(message);
    return { kind: "hinted", message, repeatOnExit: true };
  }

  if (decision.kind === "remove")
    return await removeAgentDocsPointer(projectDir);

  // With no docs, a block written earlier stays as it is: removing it would
  // make it come and go between teammates on different convex versions.
  const docsDir = await findInstalledDocsDir(projectDir);
  if (docsDir === null) return { kind: "skipped", reason: "no-docs" };

  const { changed, unbalanced } = await writePointer(projectDir, docsDir);
  if (changed.length > 0) {
    const message = agentDocsWrittenMessage(changed, docsDir, { isAgent });
    logMessage(message);
    return { kind: "wrote", files: changed, message, repeatOnExit: isAgent };
  }
  if (unbalanced.length > 0) return { kind: "unbalanced", files: unbalanced };
  return { kind: "unchanged" };
}

let synced = false;
let pendingReminder: string | null = null;

/**
 * Repeats the message from the run that wrote the block (or printed the
 * hint), once. Agents often
 * pipe a push through `tail`, which can cut off a line printed before the
 * push, so it goes out again at the end: on exit for `dev --once` and
 * `deploy` (success or failure), and after the first push in watch mode.
 * The write is synchronous so it isn't lost when the process exits with
 * stderr piped.
 */
export function printAgentDocsReminder(
  write: (text: string) => void = (text) => writeSync(2, text),
): void {
  if (pendingReminder === null) return;
  const message = pendingReminder;
  pendingReminder = null;
  try {
    write(message + "\n");
  } catch {
    // stderr is gone; nothing useful to do.
  }
}

/** Filesystem errors that come from the project, not from a bug here. */
const EXPECTED_FS_ERRORS = new Set([
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOENT",
  "EISDIR",
  "ENOTDIR",
  "ELOOP",
]);

/** Reports `error` to Sentry unless it's one the project causes. */
export function captureUnexpectedFsError(error: unknown): void {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === undefined || !EXPECTED_FS_ERRORS.has(code))
    Sentry.captureException(error);
}

/**
 * `syncAgentDocsPointer` for the push path. Runs once per CLI process, so
 * `convex dev` checks on its first push rather than every file save, and
 * never fails the push.
 */
export async function syncAgentDocsPointerOnce(
  args: Parameters<typeof syncAgentDocsPointer>[0],
): Promise<void> {
  if (synced) return;
  synced = true;
  try {
    const result = await syncAgentDocsPointer(args);
    logVerbose(`Convex docs pointer: ${JSON.stringify(result)}`);
    if (
      (result.kind === "wrote" || result.kind === "hinted") &&
      result.repeatOnExit !== false
    ) {
      pendingReminder = result.message;
      process.once("exit", () => printAgentDocsReminder());
    }
  } catch (error) {
    logVerbose(`Couldn't update the Convex docs pointer: ${String(error)}`);
    captureUnexpectedFsError(error);
  }
}

/**
 * Runs `syncAgentDocsPointerOnce` for a push from the project that
 * `configPath` (its convex.json) belongs to. A dry run does nothing.
 */
export async function syncAgentDocsPointerBeforePush({
  dryRun,
  configPath,
  ...rest
}: { dryRun: boolean | undefined; configPath: string } & Omit<
  Parameters<typeof syncAgentDocsPointer>[0],
  "projectDir"
>): Promise<void> {
  if (dryRun) return;
  await syncAgentDocsPointerOnce({
    projectDir: path.resolve(path.dirname(configPath)),
    ...rest,
  });
}

/** For tests: lets `syncAgentDocsPointerOnce` run again. */
export function resetAgentDocsPointerSync(): void {
  synced = false;
  pendingReminder = null;
}
