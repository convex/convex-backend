import type { GetServerSideProps } from "next";
import { captureException } from "@sentry/nextjs";
import type { OptInToAccept } from "generatedApi";
import { LoginTerms } from "components/login/LoginTerms";
import { LoginLayout } from "layouts/LoginLayout";
import { withServerRenderedAuthenticatedPage } from "lib/withAuthenticatedPage";
import { getServerSideProps as getDashboardProps } from "lib/ssr";
import { deleteOptInsCookie, optInsCookieName } from "lib/optInsCookie";
import { getSession } from "server/workos";

export const getServerSideProps: GetServerSideProps = async (context) => {
  const cookie = context.req.cookies[optInsCookieName()];
  if (cookie === undefined) {
    return getDashboardProps(context);
  }
  context.res.appendHeader("Set-Cookie", deleteOptInsCookie());

  let optInsToAccept: OptInToAccept[];
  try {
    optInsToAccept = JSON.parse(cookie);
  } catch (e) {
    captureException(e);
    return getDashboardProps(context);
  }
  const session = await getSession(context.req).catch(() => null);
  if (!session?.accessToken) {
    return getDashboardProps(context);
  }
  return {
    props: {
      user: session.user,
      accessToken: session.accessToken,
      initialData: { "/optins": { optInsToAccept } },
    },
  };
};

function Accept({
  initialData,
}: {
  initialData?: { "/optins"?: { optInsToAccept: OptInToAccept[] } };
}) {
  return (
    <div className="h-screen">
      <LoginLayout>
        <LoginTerms optInsToAccept={initialData?.["/optins"]?.optInsToAccept} />
      </LoginLayout>
    </div>
  );
}

export default withServerRenderedAuthenticatedPage(Accept);
