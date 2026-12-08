import { Context } from "../../bundler/context.js";
import { logMessage } from "../../bundler/log.js";
import { version } from "../version.js";
import { provisionHost, retryDelay } from "./utils/utils.js";
import { z } from "zod";

export const CONVEX_DEPLOY_CONFIG_ENV_VAR_NAME = "CONVEX_DEPLOY_CONFIG";
const VERCEL_API_BASE_URL = "https://api.vercel.com/v1";
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 10_000;

const deployConfigSchema = z.object({
  format: z.literal("vercelOidc", {
    error: (issue) =>
      `unsupported "format" ${JSON.stringify(issue.input) ?? "(missing)"}, expected "vercelOidc"`,
  }),
  tokenAlias: z.string().min(1),
});

/**
 * Exchanges a Vercel OIDC token for short-lived Convex credentials, using the
 * `tokenAlias` from `CONVEX_DEPLOY_CONFIG` (`{ "format": "vercelOidc", "tokenAlias": "<alias>" }`).
 */
export async function deployKeyFromVercelOidcToken(
  ctx: Context,
  args: { oidcToken: string; deployConfig: string },
): Promise<string> {
  const invalidConfig = (problem: string) =>
    ctx.crash({
      exitCode: 1,
      errorType: "invalid filesystem or env vars",
      printedMessage: `${CONVEX_DEPLOY_CONFIG_ENV_VAR_NAME} is invalid: ${problem}`,
    });
  let json: unknown;
  try {
    json = JSON.parse(args.deployConfig);
  } catch (err) {
    return await invalidConfig(String(err));
  }
  const parsed = deployConfigSchema.safeParse(json);
  if (!parsed.success) {
    return await invalidConfig(z.prettifyError(parsed.error));
  }
  const { tokenAlias } = parsed.data;
  const resourceToken = await postForToken(ctx, {
    step: `Minting a Vercel token for "${tokenAlias}"`,
    url: `${VERCEL_API_BASE_URL}/integrations/resources/${encodeURIComponent(tokenAlias)}/token`,
    bearerToken: args.oidcToken,
  });
  const deployKey = await postForToken(ctx, {
    step: "Exchanging the Vercel token with Convex",
    url: `${provisionHost}/vercel/oidc/exchange`,
    bearerToken: resourceToken,
  });
  logMessage(
    `Using short-lived Convex credentials from the Vercel "${tokenAlias}" integration`,
  );
  return deployKey;
}

async function postForToken(
  ctx: Context,
  args: { step: string; url: string; bearerToken: string },
): Promise<string> {
  let response: Response | undefined;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await fetch(args.url, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${args.bearerToken}`,
          "content-type": "application/json",
          "Convex-Client": `npm-cli-${version}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status < 500 || attempt === MAX_ATTEMPTS) break;
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) {
        return await ctx.crash({
          exitCode: 1,
          errorType: "transient",
          errForSentry: err,
          printedMessage: `${args.step} failed: ${String(err)}`,
        });
      }
    }
    await new Promise((resolve) =>
      setTimeout(resolve, retryDelay(attempt, null, null)),
    );
  }
  const text = await response.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: `${args.step} failed with HTTP ${response.status}: ${text || "(empty response)"}`,
    });
  }
  if (!response.ok) {
    // Vercel nests its error under `error`; Convex returns it at the top level.
    const error = body?.error ?? body;
    const code = typeof error?.code === "string" ? error.code : "unknown";
    const message = typeof error?.message === "string" ? error.message : text;
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: `${args.step} failed with HTTP ${response.status} (${code}): ${message}`,
    });
  }
  if (typeof body?.token !== "string" || body.token === "") {
    return await ctx.crash({
      exitCode: 1,
      errorType: "fatal",
      printedMessage: `${args.step} failed: the response has no token`,
    });
  }
  return body.token;
}
