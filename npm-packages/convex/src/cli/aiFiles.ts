import path from "path";
import { Command } from "@commander-js/extra-typings";
import { chalkStderr } from "chalk";
import { logMessage } from "../bundler/log.js";
import { oneoffContext } from "../bundler/context.js";
import { readProjectConfig, writeAiFilesConfig } from "./lib/config.js";
import { functionsDir } from "./lib/utils/utils.js";
import { removeAgentDocsPointer } from "./lib/aiFiles/agentDocsPointer.js";
import { installAiFiles, removeAiFiles } from "./lib/aiFiles/index.js";
import { statusAiFiles } from "./lib/aiFiles/status.js";

async function resolveProjectPaths() {
  const ctx = await oneoffContext({});
  const { configPath, projectConfig } = await readProjectConfig(ctx);
  const convexDir = path.resolve(functionsDir(configPath, projectConfig));
  const projectDir = path.resolve(path.dirname(configPath));
  const aiFilesConfig = projectConfig.aiFiles;
  return { ctx, projectDir, convexDir, aiFilesConfig, projectConfig };
}

const RETIREMENT_NOTICE =
  "`npx convex ai-files` is being retired: `npx convex dev` now keeps AGENTS.md pointing at the docs that ship in the `convex` package.";

const LEGACY_CLEANUP_DESCRIPTION =
  "Also removes what older versions installed:\n" +
  "  - Convex agent skills\n" +
  "  - convex/_generated/ai/guidelines.md, if it hasn't been edited\n" +
  "  - .cursor/rules/convex_rules.mdc";

const aiInstall = new Command("install")
  .summary("Write the Convex docs pointer to AGENTS.md and CLAUDE.md")
  .description(
    "Writes the following (or refreshes them if already present):\n" +
      "  - AGENTS.md (Convex section only, pointing agents at the docs in the convex package)\n" +
      "  - CLAUDE.md (Convex section only)\n\n" +
      LEGACY_CLEANUP_DESCRIPTION,
  )
  .allowExcessArguments(false)
  .action(async () => {
    const { ctx, projectDir, convexDir } = await resolveProjectPaths();

    const result = await installAiFiles({ projectDir, convexDir });

    if (result.kind === "error") {
      return await ctx.crash({
        exitCode: 1,
        errorType: "fatal",
        printedMessage: result.message,
      });
    }

    logMessage(`${chalkStderr.green("✔")} Convex AI files installed.`);
  });

const aiUpdate = new Command("update")
  .summary("Refresh the Convex docs pointer in AGENTS.md and CLAUDE.md")
  .description(
    "Refreshes the following:\n" +
      "  - AGENTS.md (Convex section only, pointing agents at the docs in the convex package)\n" +
      "  - CLAUDE.md (Convex section only)\n\n" +
      LEGACY_CLEANUP_DESCRIPTION,
  )
  .allowExcessArguments(false)
  .action(async () => {
    const { ctx, projectDir, convexDir } = await resolveProjectPaths();

    const result = await installAiFiles({ projectDir, convexDir });

    if (result.kind === "error") {
      return await ctx.crash({
        exitCode: 1,
        errorType: "fatal",
        printedMessage: result.message,
      });
    }

    logMessage(`${chalkStderr.green("✔")} Convex AI files updated.`);
  });

const aiStatus = new Command("status")
  .summary("Show the current status of Convex AI files")
  .description(
    "Prints whether Convex AI files are enabled, and whether AGENTS.md and\n" +
      "CLAUDE.md point agents at the Convex docs. Also lists what older versions\n" +
      "installed that `npx convex ai-files update` removes.",
  )
  .allowExcessArguments(false)
  .action(async () => {
    const { projectDir, convexDir, aiFilesConfig } =
      await resolveProjectPaths();

    await statusAiFiles({ projectDir, convexDir, aiFilesConfig });
  });

const aiRemove = new Command("remove")
  .summary("Remove all Convex AI files from the project")
  .description(
    "Removes the following:\n" +
      "  - convex/_generated/ai/ directory (ai-files.state.json, and guidelines.md from older versions)\n" +
      "  - Convex sections from AGENTS.md and CLAUDE.md, the docs pointer included\n" +
      "  - Convex agent skills\n\n" +
      "If removing the managed section leaves AGENTS.md or CLAUDE.md empty, the\n" +
      "empty file is deleted. Otherwise the rest of the file is kept.\n\n" +
      "Skills installed from other sources are not affected.\n\n" +
      "Note: `npx convex dev` adds the docs pointer back the next time it runs.",
  )
  .allowExcessArguments(false)
  .action(async () => {
    const { ctx, projectDir, convexDir } = await resolveProjectPaths();
    const result = await removeAiFiles({ projectDir, convexDir });
    if (result.kind === "error") {
      return await ctx.crash({
        exitCode: 1,
        errorType: "fatal",
        printedMessage: result.message,
      });
    }
  });

// Hidden, and kept until the rest of `ai-files` goes: the block that convex
// 1.51.2 and 1.52.0 write to AGENTS.md tells people to run it.
const aiDisable = new Command("disable")
  .summary("Stop `npx convex dev` writing the Convex docs pointer")
  .description(
    "Writes `aiFiles.enabled: false` to `convex.json` and removes the Convex\n" +
      "docs pointer from AGENTS.md and CLAUDE.md.\n\n" +
      "To turn the pointer back on, delete `aiFiles.enabled` from `convex.json`.",
  )
  .allowExcessArguments(false)
  .action(async () => {
    const { projectDir, aiFilesConfig } = await resolveProjectPaths();

    // `enabled` replaces the older `disableStalenessMessage` key.
    const { disableStalenessMessage: _, ...rest } = aiFilesConfig ?? {};
    await writeAiFilesConfig({
      projectDir,
      aiFiles: { ...rest, enabled: false },
    });
    await removeAgentDocsPointer(projectDir);

    logMessage(
      `${chalkStderr.green("✔")} Convex AI files disabled. To turn them back on, delete ${chalkStderr.bold("aiFiles.enabled")} from convex.json.`,
    );
  });

export const aiFiles = new Command("ai-files")
  .summary("Manage Convex AI files (being retired)")
  .description(
    "This command is being retired. `npx convex dev` now keeps AGENTS.md and\n" +
      "CLAUDE.md pointing AI coding assistants (Cursor, Claude Code, etc.) at the\n" +
      "docs that ship in the `convex` package.\n\n" +
      "The commands below manage that pointer and remove what older versions\n" +
      "installed.",
  )
  .hook("preAction", () => logMessage(RETIREMENT_NOTICE))
  .addCommand(aiStatus)
  .addCommand(aiInstall)
  .addCommand(aiUpdate)
  .addCommand(aiRemove)
  .addCommand(aiDisable, { hidden: true })
  .addHelpCommand(false);
