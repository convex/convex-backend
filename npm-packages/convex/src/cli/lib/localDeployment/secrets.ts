import { Context } from "../../../bundler/context.js";
import { logVerbose } from "../../../bundler/log.js";
import { ensureBackendBinaryDownloaded } from "./download.js";
import { LocalDeploymentError } from "./errors.js";
import { execFile } from "child_process";
import { promisify } from "util";
import crypto from "crypto";

export const LEGACY_LOCAL_BACKEND_INSTANCE_SECRET =
  "4361726e697461732c206c69746572616c6c79206d65616e696e6720226c6974";

/**
 * Generates an instance secret and an admin key for a new (or just upgraded) local deployment.
 */
export async function generateLocalDevSecrets(
  ctx: Context,
  {
    deploymentName,
    latestBinaryPath,
  }: {
    deploymentName: string;
    /**
     * A path to the local backend binary.
     *
     * This must always be the latest version of the local binary that has been published,
     * in order to make sure the `keygen admin-key` command is available. If you need to call
     * this without having access to the latest binary, use `generateLocalDevSecretsWithLatestBinary`
     * which will download the latest version when necessary.
     */
    latestBinaryPath: string;
  },
): Promise<{
  instanceSecret: string;
  adminKey: string;
}> {
  try {
    return await generateSecretsWithBinary(deploymentName, latestBinaryPath);
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    const detail = err.stderr ? err.stderr : err.message;
    const message = `Failed to generate admin key:\n${detail}`;
    return ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: message,
      errForSentry: new LocalDeploymentError(message),
    });
  }
}

async function generateSecretsWithBinary(
  deploymentName: string,
  binaryPath: string,
): Promise<{ instanceSecret: string; adminKey: string }> {
  logVerbose("Generating local dev secrets");

  const instanceSecret = crypto.randomBytes(32).toString("hex");
  const { stdout } = await promisify(execFile)(binaryPath, [
    "keygen",
    "admin-key",
    "--instance-name",
    deploymentName,
    "--instance-secret",
    instanceSecret,
  ]);

  return { instanceSecret, adminKey: stdout.trim() };
}

/**
 * Uses the latest binary when no preferred binary is available or key generation fails.
 */
export async function generateLocalDevSecretsWithLatestBinary(
  ctx: Context,
  {
    deploymentName,
    preferredBinaryPath,
  }: {
    deploymentName: string;
    preferredBinaryPath?: string;
  },
) {
  if (preferredBinaryPath !== undefined) {
    try {
      return await generateSecretsWithBinary(
        deploymentName,
        preferredBinaryPath,
      );
    } catch {
      logVerbose(
        "Could not generate local dev secrets with the selected backend",
      );
    }
  }

  const { binaryPath: latestBinaryPath } = await ensureBackendBinaryDownloaded(
    ctx,
    {
      kind: "latest",
    },
  );
  return generateLocalDevSecrets(ctx, { deploymentName, latestBinaryPath });
}
