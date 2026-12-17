import { NextApiRequest, NextApiResponse } from "next";
import {
  loadSealedSessionFromRequest,
  deleteSessionCookie,
  createAfterLoginCookie,
} from "server/workos";
import { safeReturnTo } from "lib/returnTo";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const returnTo = safeReturnTo(req.query.returnTo, "/login");
  const afterLogin = safeReturnTo(req.query.afterLogin, "");

  const sessionDeleted = req.query.sessionDeleted === "true";

  try {
    const session = loadSealedSessionFromRequest(req);

    res.setHeader("Set-Cookie", [
      ...deleteSessionCookie(),
      ...(afterLogin ? [createAfterLoginCookie(afterLogin)] : []),
    ]);

    if (!session || sessionDeleted) {
      return res.redirect(returnTo);
    }

    const logoutUrl = await session.getLogoutUrl({
      returnTo: `${
        process.env.WORKOS_REDIRECT_URI ||
        `https://${process.env.VERCEL_BRANCH_URL}`
      }/login`,
    });

    res.redirect(logoutUrl);
  } catch (error) {
    console.error("Error during logout:", error);
    res.redirect(returnTo);
  }
}
