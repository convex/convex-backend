import { BigBrainAuth, Context, ErrorType } from "../../../bundler/context.js";
import { Filesystem, nodeFs } from "../../../bundler/fs.js";
import { Ora } from "ora";
import {
  DeploymentSelectionWithinProject,
  deploymentSelectionWithinProjectSchema,
  DeploymentSelectionOptions,
  DetailedDeploymentCredentials,
  isProductionDeployment,
  loadSelectedDeploymentCredentials,
} from "../api.js";
import { z } from "zod";
import {
  DeploymentSelection,
  getDeploymentSelection,
} from "../deploymentSelection.js";

export interface McpOptions extends DeploymentSelectionOptions {
  projectDir?: string;
  disableTools?: string;
  dangerouslyEnableProductionDeployments?: boolean;
  cautiouslyAllowProductionPii?: boolean;
}

export class RequestContext implements Context {
  fs: Filesystem;
  deprecationMessagePrinted = false;
  spinner: Ora | undefined;
  _cleanupFns: Record<string, (exitCode: number, err?: any) => Promise<void>> =
    {};
  _bigBrainAuth: BigBrainAuth | null = null;
  constructor(public options: McpOptions) {
    this.fs = nodeFs;
    this.deprecationMessagePrinted = false;
  }

  async crash(args: {
    exitCode: number;
    errorType?: ErrorType;
    errForSentry?: any;
    printedMessage: string | null;
  }): Promise<never> {
    const cleanupFns = this._cleanupFns;
    this._cleanupFns = {};
    for (const fn of Object.values(cleanupFns)) {
      await fn(args.exitCode, args.errForSentry);
    }
    // eslint-disable-next-line no-restricted-syntax
    throw new RequestCrash(args.exitCode, args.errorType, args.printedMessage);
  }

  flushAndExit() {
    // eslint-disable-next-line no-restricted-syntax
    throw new Error("Not implemented");
  }

  registerCleanup(fn: (exitCode: number, err?: any) => Promise<void>): string {
    const handle = crypto.randomUUID();
    this._cleanupFns[handle] = fn;
    return handle;
  }

  removeCleanup(handle: string) {
    const value = this._cleanupFns[handle];
    delete this._cleanupFns[handle];
    return value ?? null;
  }

  bigBrainAuth(): BigBrainAuth | null {
    return this._bigBrainAuth;
  }

  _updateBigBrainAuth(auth: BigBrainAuth | null): void {
    this._bigBrainAuth = auth;
  }

  /**
   * The single way for a tool to get from an encoded deployment selector to
   * credentials: decode, enter the project directory, select, load, and
   * apply the production guard for the tool's access level. Tools declare
   * their access level here and nowhere else.
   */
  async resolveDeploymentSelector(
    encoded: string,
    toolAccess: McpToolAccess,
  ): Promise<{
    projectDir: string;
    credentials: DetailedDeploymentCredentials;
  }> {
    const { projectDir, deployment } = decodeDeploymentSelector(encoded);
    process.chdir(projectDir);
    const selection = await getMcpDeploymentSelection(this, deployment);
    // A `prod` or `implicitProd` selector sends `loadSelectedDeploymentCredentials`
    // to `handleProd` in api.ts, which can provision the production deployment
    // through `fetchDeploymentCredentialsProvisioningDevOrProdMaybeThrows`, so
    // refuse those before loading. Skip this when `getMcpDeploymentSelection`
    // returned an `existingDeployment` (deploy key, --admin-key, --url): it
    // ignores the agent's selector then, and the check below sees what loads.
    if (
      selection.kind !== "existingDeployment" &&
      (deployment.kind === "prod" || deployment.kind === "implicitProd")
    ) {
      await assertProductionAccess(this, toolAccess);
    }
    const credentials = await loadSelectedDeploymentCredentials(
      this,
      selection,
    );
    // Guard on the loaded credentials, not on `deployment.kind`: the selector
    // is unsigned base64 the agent can write, and `deploymentName` and
    // `deploymentSelector` selections reach production too, as does a prod
    // `CONVEX_DEPLOY_KEY` or a prod admin key passed with --admin-key.
    if (isProductionDeployment(credentials)) {
      await assertProductionAccess(this, toolAccess);
    }
    return { projectDir, credentials };
  }

  /**
   * The most a tool may do with these credentials under this server's flags.
   * `status` reports this so agents see the same rule
   * `resolveDeploymentSelector` enforces.
   */
  allowedToolAccess(credentials: DetailedDeploymentCredentials): McpToolAccess {
    if (
      !isProductionDeployment(credentials) ||
      this.options.dangerouslyEnableProductionDeployments
    ) {
      return "mutating";
    }
    return this.productionPiiAllowed ? "readOnlyPii" : "readOnlyNoPii";
  }

  get productionDeploymentsDisabled() {
    return !this.options.dangerouslyEnableProductionDeployments;
  }

  get productionPiiAllowed() {
    return (
      this.options.dangerouslyEnableProductionDeployments ||
      this.options.cautiouslyAllowProductionPii
    );
  }
}

/**
 * How much a tool does with a deployment, which decides what it may do with
 * production: `mutating` tools need --dangerously-enable-production-deployments,
 * `readOnlyPii` tools (data, logs, queries) also accept
 * --cautiously-allow-production-pii, and `readOnlyNoPii` tools (insights,
 * functionSpec, tables) are always allowed.
 */
export type McpToolAccess = "mutating" | "readOnlyPii" | "readOnlyNoPii";

async function assertProductionAccess(
  ctx: RequestContext,
  toolAccess: McpToolAccess,
): Promise<void> {
  switch (toolAccess) {
    case "mutating":
      if (ctx.productionDeploymentsDisabled) {
        return await ctx.crash({
          exitCode: 1,
          errorType: "fatal",
          printedMessage:
            "This tool cannot be used with production deployments. Use a read-only tool like `insights` instead, or enable production access with --dangerously-enable-production-deployments.",
        });
      }
      return;
    case "readOnlyPii":
      if (!ctx.productionPiiAllowed) {
        return await ctx.crash({
          exitCode: 1,
          errorType: "fatal",
          printedMessage:
            "This read-only tool may expose PII from production. Enable with --cautiously-allow-production-pii, or use --dangerously-enable-production-deployments for full access.",
        });
      }
      return;
    case "readOnlyNoPii":
      return;
    default: {
      toolAccess satisfies never;
    }
  }
}

export class RequestCrash {
  printedMessage: string;
  constructor(
    private exitCode: number,
    private errorType: ErrorType | undefined,
    printedMessage: string | null,
  ) {
    this.printedMessage = printedMessage ?? "Unknown error";
  }

  toString(): string {
    return this.printedMessage;
  }
}

// Unfortunately, MCP clients don't seem to handle nested JSON objects very
// well (even though this is within spec). To work around this, encode the
// deployment selectors as an obfuscated string that the MCP client can
// opaquely pass around.
export function encodeDeploymentSelector(
  projectDir: string,
  deployment: DeploymentSelectionWithinProject,
) {
  const payload = {
    projectDir,
    deployment,
  };
  // ASCII JSON escapes support Unicode paths with the existing Latin-1 decoder.
  const serialized = JSON.stringify(payload).replace(
    /[\u0080-\uffff]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${deployment.kind}:${btoa(serialized)}`;
}

const payloadSchema = z.object({
  projectDir: z.string(),
  deployment: deploymentSelectionWithinProjectSchema,
});

/**
 * Decode a selector without the production guard. Only for reading the
 * project directory or echoing the selection back (`mcp.ts` uses it to `chdir`
 * before each tool call); tools that act on a deployment must go through
 * `RequestContext.resolveDeploymentSelector`, which applies the guard.
 */
export function decodeDeploymentSelector(encoded: string) {
  const [_, serializedPayload] = encoded.split(":");
  return payloadSchema.parse(JSON.parse(atob(serializedPayload)));
}

/**
 * Get the deployment selection for MCP tools. The agent can pass different
 * values of `selectionWithinProject` into a tool, so we overwrite the
 * `selectionWithinProject` of the `DeploymentSelection` if it exists.
 *
 * Overwriting applies to `unspecified` too, on purpose: an agent that names no
 * deployment gets the member's own dev deployment, whatever `CONVEX_DEPLOYMENT`
 * pins. That relies on `handleOwnDev` authorizing a dev-typed pin by name (so a
 * `dev:` pin resolves to that deployment) while treating a `prod:` pin as
 * identifying only the project (so `unspecified` never reaches production).
 */
export async function getMcpDeploymentSelection(
  ctx: RequestContext,
  decodedDeploymentSelector: DeploymentSelectionWithinProject,
): Promise<DeploymentSelection> {
  const initialSelection = await getDeploymentSelection(ctx, ctx.options);
  const hasSelectionWithinProject =
    initialSelection.kind !== "existingDeployment";
  return {
    ...initialSelection,
    ...(hasSelectionWithinProject && {
      selectionWithinProject: decodedDeploymentSelector,
    }),
  };
}
