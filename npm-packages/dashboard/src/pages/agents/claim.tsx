import type { GetServerSideProps } from "next";
import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import { getServerSideProps as getDashboardProps } from "lib/ssr";
import { ClaimAgent, CLAIM_TOKEN_COOKIE } from "components/agents/ClaimAgent";

// WorkOS puts the claim attempt token in the claim URL's query string.
// Analytics, session replay, and the login and opt-in redirects all record the
// page URL, so the token moves into a cookie before the browser loads the page.
export const getServerSideProps: GetServerSideProps = async (context) => {
  const { token: tokenParam } = context.query;
  if (tokenParam === undefined) {
    return getDashboardProps(context);
  }
  const token = Array.isArray(tokenParam) ? (tokenParam[0] ?? "") : tokenParam;
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  context.res.setHeader(
    "Set-Cookie",
    `${CLAIM_TOKEN_COOKIE}=${encodeURIComponent(token)}; Path=/agents/claim;${secure} SameSite=Lax; Max-Age=${60 * 60}`,
  );
  const { name } = context.query;
  const destination =
    typeof name === "string"
      ? `/agents/claim?${new URLSearchParams({ name })}`
      : "/agents/claim";
  return { redirect: { destination, permanent: false } };
};

export default withAuthenticatedPage(ClaimAgent);
