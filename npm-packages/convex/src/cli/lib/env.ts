import { chalkStderr } from "chalk";
import * as dotenv from "dotenv";
import { Context } from "../../bundler/context.js";
import {
  logFailure,
  logFinishedStep,
  logMessage,
  logOutput,
} from "../../bundler/log.js";
import { runSystemQuery } from "./run.js";
import { typedDeploymentClient } from "./utils/utils.js";
import { readFromStdin } from "./utils/stdin.js";
import { promptSecret } from "./utils/prompts.js";
import { detectAiAgent } from "./utils/aiAgent.js";
import {
  EXPECTED_CONVEX_URL_NAMES,
  EXPECTED_SITE_URL_NAMES,
} from "./envvars.js";
import { formatEnvValueForDotfile } from "./formatEnvValueForDotfile.js";
import {
  CONVEX_DEPLOY_KEY_ENV_VAR_NAME,
  CONVEX_DEPLOYMENT_ENV_VAR_NAME,
  CONVEX_DEPLOYMENT_TOKEN_ENV_VAR_NAME,
  CONVEX_SELF_HOSTED_URL_VAR_NAME,
  CONVEX_SELF_HOSTED_ADMIN_KEY_VAR_NAME,
} from "./utils/utils.js";

function formatList(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export type EnvVarChange = {
  name: string;
  value: string | null; // null = delete
  // Omitted: a secret or config variable stays one, and the deployment
  // decides for a new variable or one that is neither yet.
  secret?: boolean;
};

export type EnvVar = {
  name: string;
  // SECRET_ENV_VAR_PLACEHOLDER when `secret` is set: secrets can't be read
  // back.
  value: string;
  // Null while it is undecided whether the variable is a secret. Absent on
  // deployments that predate secrets.
  secret?: boolean | null;
};

// What deployments serve in place of a secret's value.
export const SECRET_ENV_VAR_PLACEHOLDER = "[Secret omitted]";

// A secret as `env list` and the dashboard's "Copy All" write it: a comment,
// so that the output is a valid .env file that holds no fake value.
const COMMENTED_SECRET =
  /^[ \t]*#[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*\[Secret omitted\][ \t]*$/gm;

// dotenv's line pattern (lib/main.js in dotenv 16), to find where each value
// lies in the text: `dotenv.parse` doesn't report it.
const DOTENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

// The names of the secrets that .env text holds as comments. A line inside a
// quoted multiline value is part of that value, even when it reads like a
// commented secret.
function commentedSecretNames(content: string): string[] {
  const lines = content.replace(/\r\n?/gm, "\n");
  const valueSpans = Array.from(lines.matchAll(DOTENV_LINE), (match) => {
    // The value group starts right after the first "=" or ":", since neither
    // can appear in a key or before it.
    const start = match.index! + match[0].search(/[=:]/) + 1;
    return { start, end: start + (match[2]?.length ?? 0) };
  });
  return Array.from(lines.matchAll(COMMENTED_SECRET))
    .filter(
      (match) =>
        !valueSpans.some(
          ({ start, end }) => start <= match.index! && match.index! < end,
        ),
    )
    .map((match) => match[1]);
}

function warnAboutSkippedPlaceholders(skipped: Set<string>) {
  if (skipped.size === 0) {
    return;
  }
  const names = [...skipped];
  const one = names.length === 1;
  logMessage(
    `${chalkStderr.yellow("⚠")} Skipped ${one ? "1 secret" : `${names.length} secrets`}, because the input has \`${SECRET_ENV_VAR_PLACEHOLDER}\` in place of ${one ? "its value" : "their values"}:\n` +
      names.map((name) => `    ${chalkStderr.bold(name)}`).join("\n") +
      `\n  To set ${one ? "it" : "them"}, run \`npx convex env set NAME\`.`,
  );
}

export interface EnvVarBackend {
  get(name: string): Promise<EnvVar | null>;
  list(): Promise<EnvVar[]>;
  update(changes: EnvVarChange[]): Promise<void>;
  notice: string;
}

export function deploymentEnvBackend(
  ctx: Context,
  deployment: {
    deploymentUrl: string;
    adminKey: string;
    deploymentNotice?: string;
  },
): EnvVarBackend {
  return {
    async get(name) {
      const envVar = (await runSystemQuery(ctx, {
        ...deployment,
        functionName: "_system/cli/queryEnvironmentVariables:get",
        componentPath: undefined,
        args: { name },
      })) as EnvVar | null;
      return envVar;
    },
    async list() {
      return (await runSystemQuery(ctx, {
        ...deployment,
        functionName: "_system/cli/queryEnvironmentVariables",
        componentPath: undefined,
        args: {},
      })) as EnvVar[];
    },
    async update(changes) {
      await typedDeploymentClient(ctx, deployment).POST(
        "/update_environment_variables",
        { body: { changes } },
      );
    },
    notice: deployment.deploymentNotice ?? "",
  };
}

export async function envSet(
  ctx: Context,
  backend: EnvVarBackend,
  originalName: string | undefined,
  originalValue: string | undefined,
  options?: {
    fromFile?: string;
    force?: boolean;
    // From `--type` or `--secret`. Undefined when neither is passed.
    secret?: boolean;
  },
) {
  const { fromFile, force = false, secret } = options ?? {};
  if (originalName) {
    let name = originalName,
      value: string;
    const parsed = await allowEqualsSyntax(ctx, originalName, originalValue);
    if (parsed) {
      [name, value] = parsed;
    } else if (fromFile) {
      value = await getFileContents(ctx, fromFile);
    } else if (!process.stdin.isTTY) {
      value = await getStdIn(ctx);
    } else {
      value = await promptSecret(ctx, {
        message: `Enter value for ${name}:`,
      });
    }
    await backend.update([{ name, value, ...secretField(secret) }]);
    logFinishedStep(
      `Successfully set ${chalkStderr.bold(name)}${backend.notice}`,
    );
    return true;
  }
  let content: string, source: string;
  if (fromFile) {
    content = await getFileContents(ctx, fromFile);
    source = fromFile;
  } else if (!process.stdin.isTTY) {
    content = await getStdIn(ctx);
    source = "stdin";
  } else {
    return false;
  }
  await envSetFromContent(ctx, backend, {
    content,
    source,
    force,
    secret,
  });
  return true;
}

function secretField(secret: boolean | undefined): { secret?: boolean } {
  return secret === undefined ? {} : { secret };
}

export async function envGet(
  ctx: Context,
  backend: EnvVarBackend,
  name: string,
) {
  const envVar = await backend.get(name);
  if (envVar === null) {
    logFailure(`Environment variable "${name}" not found${backend.notice}`);
    return;
  }
  logOutput(`${envVar.value}`);
}

export async function envRemove(
  ctx: Context,
  backend: EnvVarBackend,
  name: string,
) {
  await backend.update([{ name, value: null }]);
  logFinishedStep(
    `Successfully unset ${chalkStderr.bold(name)}${backend.notice}`,
  );
}

export async function envList(
  ctx: Context,
  backend: EnvVarBackend,
  options?: { namesOnly?: boolean; includeValues?: boolean },
) {
  const envs = await backend.list();
  if (envs.length === 0) {
    logMessage(`No environment variables set${backend.notice}`);
    return;
  }
  // Agents tend to run `env list` to check what is set, which copies every
  // secret into their context. They get names unless they ask for values.
  const agent =
    options?.namesOnly || options?.includeValues ? null : await detectAiAgent();
  const namesOnly = options?.namesOnly || agent !== null;
  for (const { name, value, secret } of envs) {
    if (namesOnly) {
      logOutput(name);
      continue;
    }
    if (secret) {
      // Matched by COMMENTED_SECRET when this output is fed back to
      // `env set`.
      logOutput(`# ${name}=${SECRET_ENV_VAR_PLACEHOLDER}`);
      continue;
    }
    const { formatted, warning } = formatEnvValueForDotfile(value);
    if (warning) {
      logMessage(`Warning (${name}): ${warning}`);
    }
    logOutput(`${name}=${formatted}`);
  }
  if (agent !== null) {
    logMessage(
      `Listed names only because an AI agent (${agent}) appears to be running this command. Pass --include-values to print the values too.`,
    );
  }
}

async function getFileContents(
  ctx: Context,
  filePath: string,
): Promise<string> {
  if (!ctx.fs.exists(filePath)) {
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: `error: file not found: ${filePath}`,
    });
  }
  return ctx.fs.readUtf8File(filePath);
}

async function getStdIn(ctx: Context): Promise<string> {
  try {
    return await readFromStdin();
  } catch (error) {
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: `error: failed to read from stdin: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

async function envSetFromContent(
  ctx: Context,
  backend: EnvVarBackend,
  options: {
    content: string;
    source: string;
    force: boolean;
    secret: boolean | undefined;
  },
) {
  const { content, source, force, secret } = options;
  const parsedEnv = dotenv.parse(content);

  // Filter out CLI-managed environment variables
  const envVars = Object.entries(parsedEnv);
  const filteredVars: string[] = [];

  const envVarsToSet: [string, string][] = [];
  const managedVars = new Set<string>([
    CONVEX_DEPLOY_KEY_ENV_VAR_NAME,
    CONVEX_DEPLOYMENT_TOKEN_ENV_VAR_NAME,
    CONVEX_DEPLOYMENT_ENV_VAR_NAME,
    CONVEX_SELF_HOSTED_URL_VAR_NAME,
    CONVEX_SELF_HOSTED_ADMIN_KEY_VAR_NAME,
    ...EXPECTED_CONVEX_URL_NAMES,
    ...EXPECTED_SITE_URL_NAMES,
  ]);
  // Secrets exported without their value, commented out or not. Setting the
  // placeholder from a file is almost always a copy mistake; `env set NAME
  // VALUE` still sets it for anyone who means it.
  const skippedPlaceholders = new Set(commentedSecretNames(content));
  for (const [name, value] of envVars) {
    if (managedVars.has(name)) {
      filteredVars.push(name);
    } else if (value === SECRET_ENV_VAR_PLACEHOLDER) {
      skippedPlaceholders.add(name);
    } else {
      envVarsToSet.push([name, value]);
    }
  }

  if (filteredVars.length > 0) {
    const varNames = filteredVars.map((n) => chalkStderr.bold(n));
    const formattedNames = formatList(varNames);
    logMessage(
      `Skipping ${filteredVars.length} CLI-managed environment variable${filteredVars.length === 1 ? "" : "s"}: ${formattedNames}`,
    );
  }

  if (envVarsToSet.length === 0) {
    if (envVars.length === 0 && skippedPlaceholders.size === 0) {
      logMessage(`No environment variables found in ${source}.`);
    }
    warnAboutSkippedPlaceholders(skippedPlaceholders);
    return;
  }

  // Fetch existing environment variables
  const existingEnvVars = await backend.list();

  const existingEnvMap = new Map(
    existingEnvVars.map((env) => [env.name, env.value]),
  );

  // Categorize the environment variables
  const newVars: [string, string][] = [];
  const updatedVars: [string, string][] = [];
  const unchangedVars: [string, string][] = [];
  const conflicts: { name: string; existing: string; new: string }[] = [];

  for (const [name, value] of envVarsToSet) {
    const existingValue = existingEnvMap.get(name);
    if (existingValue === undefined) {
      newVars.push([name, value]);
    } else if (existingValue === value) {
      unchangedVars.push([name, value]);
    } else if (force) {
      updatedVars.push([name, value]);
    } else {
      conflicts.push({ name, existing: existingValue, new: value });
    }
  }

  // Check for conflicts if not replacing
  if (conflicts.length > 0) {
    const varNames = conflicts.map((c) => chalkStderr.bold(c.name));
    const formattedNames = formatList(varNames);
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage:
        `error: environment variable${conflicts.length === 1 ? "" : "s"} ${formattedNames} already exist${conflicts.length === 1 ? "s" : ""} with different value${conflicts.length === 1 ? "" : "s"}.\n\n` +
        `Use ${chalkStderr.bold("--force")} to overwrite existing values.`,
    });
  }

  // With `--type`, unchanged variables are sent too, so that the type applies
  // to them. Without it, sending them would overwrite any value set since
  // `list`, which only `--force` allows.
  const changes: EnvVarChange[] = envVarsToSet
    .filter(
      ([name, value]) =>
        secret !== undefined || existingEnvMap.get(name) !== value,
    )
    .map(([name, value]) => ({
      name,
      value,
      ...secretField(secret),
    }));
  if (changes.length === 0) {
    logMessage(
      `All ${envVarsToSet.length} environment variable${envVarsToSet.length === 1 ? "" : "s"} from ${chalkStderr.bold(source)} already set${backend.notice}`,
    );
    warnAboutSkippedPlaceholders(skippedPlaceholders);
    return;
  }
  await backend.update(changes);

  const parts = [];
  if (newVars.length > 0) parts.push(`${newVars.length} new`);
  if (updatedVars.length > 0) parts.push(`${updatedVars.length} updated`);
  if (unchangedVars.length > 0) parts.push(`${unchangedVars.length} unchanged`);
  logFinishedStep(
    `Successfully set ${changes.length} environment variable${changes.length === 1 ? "" : "s"} from ${chalkStderr.bold(source)} (${parts.join(", ")})${backend.notice}`,
  );
  warnAboutSkippedPlaceholders(skippedPlaceholders);
}

async function allowEqualsSyntax(
  ctx: Context,
  name: string,
  value: string | undefined,
): Promise<[string, string] | null> {
  if (/^[a-zA-Z][a-zA-Z0-9_]*=/.test(name)) {
    const [n, ...values] = name.split("=");
    if (value === undefined) {
      return [n, values.join("=")];
    } else {
      await ctx.crash({
        exitCode: 1,
        errorType: "fatal",
        printedMessage: `When setting an environment variable, you can either set a value with 'NAME=value', or with NAME value, but not both. Are you missing quotes around the CLI argument? Try: \n  npx convex env set '${name} ${value}'`,
      });
    }
  }
  if (value === undefined) return null;
  return [name, value];
}
