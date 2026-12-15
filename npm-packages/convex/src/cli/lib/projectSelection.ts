import { chalkStderr } from "chalk";
import path from "path";
import { Context } from "../../bundler/context.js";
import { logFailure, logFinishedStep, showSpinner } from "../../bundler/log.js";
import { createProject } from "./api.js";
import type { TeamResponse } from "../generatedApi.js";
import { readProjectConfig } from "./config.js";
import { projectDashboardUrl } from "./dashboard.js";
import { doInitConvexFolder } from "./codegen.js";
import { attemptSetupAiFiles } from "./aiFiles/index.js";
import { promptOptions, promptString } from "./utils/prompts.js";
import {
  functionsDir,
  hasProjects,
  logAndHandleFetchError,
  selectDevDeploymentType,
  selectRegionOrUseDefault,
  validateOrSelectProject,
  validateOrSelectTeam,
} from "./utils/utils.js";

export type ChosenConfiguration =
  // `--configure new`
  | "new"
  // `--configure existing`
  | "existing"
  // `--configure`
  | "ask"
  // `--configure` was not specified
  | null;

export async function selectProject(
  ctx: Context,
  chosenConfiguration: ChosenConfiguration,
  cmdOptions: {
    team?: string | undefined;
    project?: string | undefined;
    devDeployment?: "cloud" | "local" | undefined;
    defaultProjectName?: string | undefined;
  },
): Promise<{
  teamSlug: string;
  projectSlug: string;
  devDeployment: "cloud" | "local";
}> {
  // Prompt the user to select a project.
  const choice =
    chosenConfiguration !== "ask" && chosenConfiguration !== null
      ? chosenConfiguration
      : await askToConfigure(ctx);
  const { team, chosen: choseTeamInteractively } = await validateOrSelectTeam(
    ctx,
    cmdOptions.team,
    "Team:",
  );
  switch (choice) {
    case "new":
      return selectNewProject(ctx, chosenConfiguration, {
        team,
        choseTeamInteractively,
        project: cmdOptions.project,
        devDeployment: cmdOptions.devDeployment,
        defaultProjectName: cmdOptions.defaultProjectName,
      });
    case "existing":
      return selectExistingProject(ctx, chosenConfiguration, {
        team,
        choseTeamInteractively,
        project: cmdOptions.project,
        devDeployment: cmdOptions.devDeployment,
      });
    default:
      return await ctx.crash({
        exitCode: 1,
        errorType: "fatal",
        printedMessage: "No project selected.",
      });
  }
}

const cwd = path.basename(process.cwd());
async function selectNewProject(
  ctx: Context,
  chosenConfiguration: ChosenConfiguration,
  config: {
    team: TeamResponse;
    choseTeamInteractively: boolean;
    project?: string | undefined;
    devDeployment?: "cloud" | "local" | undefined;
    defaultProjectName?: string | undefined;
  },
) {
  const { team: selectedTeam, choseTeamInteractively: didChooseBetweenTeams } =
    config;
  let projectName: string = config.project || cwd;
  let choseProjectInteractively = false;
  if (!config.project) {
    projectName = await promptString(ctx, {
      message: "Project name:",
      default: config.defaultProjectName || cwd,
    });
    choseProjectInteractively = true;
  }

  const { devDeployment } = await selectDevDeploymentType(ctx, {
    chosenConfiguration,
    newOrExisting: "new",
    teamSlug: selectedTeam.slug,
    userHasChosenSomethingInteractively:
      didChooseBetweenTeams || choseProjectInteractively,
    projectSlug: undefined,
    devDeploymentFromFlag: config.devDeployment,
  });

  const { projectSlug } = await createNewProject(ctx, {
    team: selectedTeam,
    projectName,
    devDeployment,
    mentionTeam: didChooseBetweenTeams,
  });
  return { teamSlug: selectedTeam.slug, projectSlug, devDeployment };
}

/**
 * Creates the project (with a cloud dev deployment when `devDeployment` is
 * "cloud") and initializes the local `convex/` folder for it.
 */
async function createNewProject(
  ctx: Context,
  {
    team: selectedTeam,
    projectName,
    devDeployment,
    mentionTeam,
  }: {
    team: TeamResponse;
    projectName: string;
    devDeployment: "cloud" | "local";
    mentionTeam: boolean;
  },
): Promise<{ projectSlug: string }> {
  const region =
    devDeployment === "cloud"
      ? await selectRegionOrUseDefault(ctx, selectedTeam, "dev")
      : null;

  showSpinner("Creating new Convex project...");

  const deploymentToProvision =
    devDeployment === "cloud"
      ? {
          deploymentType: "dev" as const,
          region,
        }
      : null;

  let projectSlug;
  try {
    ({ projectSlug } = await createProject(ctx, {
      teamId: selectedTeam.id,
      projectName,
      deploymentToProvision,
    }));
  } catch (err) {
    logFailure("Unable to create project.");
    return await logAndHandleFetchError(ctx, err);
  }
  const teamSlug = selectedTeam.slug;
  const teamMessage = mentionTeam
    ? " in team " + chalkStderr.bold(teamSlug)
    : "";
  logFinishedStep(
    `Created project ${chalkStderr.bold(
      projectSlug,
    )}${teamMessage}, manage it at ${chalkStderr.bold(
      projectDashboardUrl(teamSlug, projectSlug),
    )}`,
  );

  await doInitConvexFolder(ctx);
  const { configPath, projectConfig } = await readProjectConfig(ctx);
  const folder = functionsDir(configPath, projectConfig);
  await attemptSetupAiFiles({
    ctx,
    aiFilesConfig: projectConfig.aiFiles,
    convexDir: path.resolve(folder),
    projectDir: path.resolve(path.dirname(configPath)),
  });
  return { projectSlug };
}

async function selectExistingProject(
  ctx: Context,
  chosenConfiguration: ChosenConfiguration,
  config: {
    team: TeamResponse;
    choseTeamInteractively: boolean;
    project?: string | undefined;
    devDeployment?: "cloud" | "local" | undefined;
  },
): Promise<{
  teamSlug: string;
  projectSlug: string;
  devDeployment: "cloud" | "local";
}> {
  const {
    team: { id: teamId, slug: teamSlug },
    choseTeamInteractively: chosen,
  } = config;

  const projectSlug = await validateOrSelectProject(
    ctx,
    config.project,
    teamId,
    "Configure project",
    "Project:",
  );
  if (projectSlug === null) {
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: "Run the command again to create a new project instead.",
    });
  }
  const { devDeployment } = await selectDevDeploymentType(ctx, {
    chosenConfiguration,
    newOrExisting: "existing",
    teamSlug,
    projectSlug,
    userHasChosenSomethingInteractively: chosen || !config.project,
    devDeploymentFromFlag: config.devDeployment,
  });

  logFinishedStep(`Reinitialized project ${chalkStderr.bold(projectSlug)}`);

  return { teamSlug, projectSlug, devDeployment };
}

async function askToConfigure(ctx: Context): Promise<"new" | "existing"> {
  if (!(await hasProjects(ctx))) {
    return "new";
  }
  return await promptOptions(ctx, {
    message: "What would you like to configure?",
    default: "new",
    choices: [
      { name: "create a new project", value: "new" },
      { name: "choose an existing project", value: "existing" },
    ],
  });
}
