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
  const newOrExisting =
    chosenConfiguration !== "ask" && chosenConfiguration !== null
      ? chosenConfiguration
      : await askToConfigure(ctx);
  const { team, chosen: choseTeamInteractively } = await validateOrSelectTeam(
    ctx,
    cmdOptions.team,
    "Team:",
  );
  const project =
    newOrExisting === "new"
      ? await chooseNewProjectName(ctx, {
          project: cmdOptions.project,
          defaultProjectName: cmdOptions.defaultProjectName,
        })
      : await chooseExistingProject(ctx, { team, project: cmdOptions.project });

  const { devDeployment } = await selectDevDeploymentType(ctx, {
    chosenConfiguration,
    teamSlug: team.slug,
    projectSlug: project.kind === "existing" ? project.projectSlug : null,
    userHasChosenSomethingInteractively:
      choseTeamInteractively || project.choseInteractively,
    devDeploymentFromFlag: cmdOptions.devDeployment,
  });

  if (project.kind === "existing") {
    logFinishedStep(
      `Reinitialized project ${chalkStderr.bold(project.projectSlug)}`,
    );
    return {
      teamSlug: team.slug,
      projectSlug: project.projectSlug,
      devDeployment,
    };
  }
  const { projectSlug } = await createNewProject(ctx, {
    team,
    projectName: project.projectName,
    devDeployment,
    mentionTeam: choseTeamInteractively,
  });
  return { teamSlug: team.slug, projectSlug, devDeployment };
}

type ProjectChoice = { choseInteractively: boolean } & (
  | { kind: "new"; projectName: string }
  | { kind: "existing"; projectSlug: string }
);

const cwd = path.basename(process.cwd());
async function chooseNewProjectName(
  ctx: Context,
  config: {
    project?: string | undefined;
    defaultProjectName?: string | undefined;
  },
): Promise<ProjectChoice> {
  if (config.project) {
    return {
      kind: "new",
      projectName: config.project,
      choseInteractively: false,
    };
  }
  const projectName = await promptString(ctx, {
    message: "Project name:",
    default: config.defaultProjectName || cwd,
  });
  return { kind: "new", projectName, choseInteractively: true };
}

async function chooseExistingProject(
  ctx: Context,
  config: { team: TeamResponse; project?: string | undefined },
): Promise<ProjectChoice> {
  const projectSlug = await validateOrSelectProject(
    ctx,
    config.project,
    config.team.id,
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
  return {
    kind: "existing",
    projectSlug,
    choseInteractively: !config.project,
  };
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
