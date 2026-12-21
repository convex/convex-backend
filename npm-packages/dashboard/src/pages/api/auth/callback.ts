import { NextApiRequest, NextApiResponse } from "next";
import { WorkOS } from "@workos-inc/node";
import { captureException, captureMessage, startSpan } from "@sentry/nextjs";
import {
  createSessionCookie,
  deleteOAuthNonceCookie,
  oauthNonceCookieName,
  withWorkOSTimeout,
} from "server/workos";
import { isLoginUrl } from "lib/returnTo";
import { parseOAuthState } from "lib/oauthState";
import { loginErrorPath } from "lib/loginError";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const workos = new WorkOS(process.env.WORKOS_API_SECRET, {
    clientId: process.env.WORKOS_CLIENT_ID,
  });

  // The authorization code returned by AuthKit
  const code = req.query.code as string;
  const state = req.query.state as string;
  const oauthState = parseOAuthState(state);
  const stateReturnTo = oauthState?.returnTo ?? "/";
  const nonceCookie = req.cookies[oauthNonceCookieName()];
  const stateMatchesBrowser =
    oauthState !== null && nonceCookie === oauthState.nonce;

  const { resource_id, path, url } = req.query;

  const restartOrFail = () => {
    if (oauthState?.restarted) {
      captureMessage(
        "Auth callback state does not match the browser's nonce cookie after restarting sign-in",
        "warning",
      );
      return res.redirect(loginErrorPath(stateReturnTo, "state_mismatch"));
    }
    const params = new URLSearchParams({
      returnTo: stateReturnTo,
      ...(oauthState?.organizationId
        ? { organizationId: oauthState.organizationId }
        : {}),
      restarted: "1",
    });
    return res.redirect(`/api/auth/login?${params}`);
  };

  if (!code) {
    return res.status(400).send("No code provided");
  }

  try {
    const authenticateResponse = await startSpan(
      { name: "authenticateWithCode", op: "workos" },
      () =>
        withWorkOSTimeout(
          "authenticateWithCode",
          workos.userManagement.authenticateWithCode({
            clientId: process.env.WORKOS_CLIENT_ID || "",
            code,
            session: {
              sealSession: true,
              cookiePassword: process.env.WORKOS_COOKIE_PASSWORD,
            },
          }),
        ),
    );

    const { sealedSession, authenticationMethod } = authenticateResponse;

    if (!sealedSession) {
      return res
        .status(500)
        .json({ error: "No sealed session returned from WorkOS" });
    }

    // Vercel Marketplace starts sign-in from Vercel instead of login.ts, so it
    // arrives without our state or nonce cookie.
    if (
      !stateMatchesBrowser &&
      authenticationMethod !== "VercelMarketplaceOAuth"
    ) {
      return restartOrFail();
    }

    res.setHeader("Set-Cookie", [
      ...createSessionCookie(sealedSession),
      deleteOAuthNonceCookie(),
    ]);

    // Skip `/api` routes, which would loop back through auth.
    let returnTo = stateReturnTo.startsWith("/api") ? "/" : stateReturnTo;

    // url is a query parameter that is only set by the Vercel auth flow
    // if it is set, and looks like a redirect to the device-auth flow,
    // we redirect to the device-auth flow.
    if (isLoginUrl(url, process.env.WORKOS_LOGIN_URL)) {
      returnTo = url;
    } else if (typeof path === "string" || typeof resource_id === "string") {
      const key = typeof path === "string" ? "vercelPath" : "projectId";
      const value = typeof path === "string" ? path : resource_id;
      returnTo = addQueryParam(returnTo, key, value as string);
    } else if (
      authenticationMethod === "VercelOAuth" ||
      authenticationMethod === "VercelMarketplaceOAuth"
    ) {
      returnTo = addQueryParam(returnTo, "vercelLogin", "true");
    }

    // Redirect the user to the homepage
    res.redirect(returnTo);
  } catch (error: any) {
    if (
      stateMatchesBrowser &&
      error.status === 403 &&
      error.rawData?.code === "email_verification_required"
    ) {
      const params = new URLSearchParams({
        email: error.rawData.email,
        pending_authentication_token:
          error.rawData.pending_authentication_token,
        state: state ?? "",
        redirect_uri: stateReturnTo,
      });
      res.redirect(
        `${process.env.WORKOS_LOGIN_URL}/email-verification?${params}`,
      );
      return;
    }
    // A duplicate callback fails the code exchange after the first request
    // already used the code and deleted the nonce cookie.
    if (oauthState !== null && !stateMatchesBrowser) {
      return restartOrFail();
    }
    if (error instanceof Error) {
      error.message = error.message.replaceAll(code, "[Filtered]");
    }
    captureException(error);
    // Show the friendly retry page. Without this the handler would fall through
    // without sending a response, hanging the function until Vercel times out.
    res.redirect(loginErrorPath(stateReturnTo, "callback_failed"));
  }
}

function addQueryParam(url: string, key: string, value: string) {
  const symbol = url.includes("?") ? "&" : "?";
  return `${url}${symbol}${key}=${value}`;
}
