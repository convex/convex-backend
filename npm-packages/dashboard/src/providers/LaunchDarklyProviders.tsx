import React, { useContext, useEffect } from "react";
import { useRouter } from "next/router";
import {
  basicLogger,
  createLDReactProvider,
  LDReactContext,
} from "@launchdarkly/react-sdk";
import {
  launchDarklyContextKey,
  useGlobalLDContext,
  useLaunchDarklyIdentified,
} from "hooks/useLaunchDarkly";
import { useLDContext } from "hooks/useLaunchDarklyContext";
import { useAccessToken } from "hooks/useServerSideData";

export function LaunchDarklyProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();

  const clientSideID = process.env.NEXT_PUBLIC_LAUNCHDARKLY_SDK_CLIENT_SIDE_ID;
  if (!clientSideID) {
    throw new Error("LaunchDarkly Client Side ID not set");
  }

  const [, setContext] = useGlobalLDContext();
  const localContext = useLDContext();
  useEffect(() => {
    if (!router.query.deploymentName && localContext) {
      setContext(localContext);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(localContext), router.query.deploymentName]);

  const LDProvider = getLDProvider(clientSideID);
  return <LDProvider>{children}</LDProvider>;
}

// Created outside React so Strict Mode's double render doesn't start a second
// client. The SDK caches each context's flags in local storage, so a returning
// member's flags are available before the network responds.
let ldProvider: ReturnType<typeof createLDReactProvider> | undefined;
function getLDProvider(clientSideID: string) {
  ldProvider ??= createLDReactProvider(
    clientSideID,
    // If in test mode, default the user to a test user with a stable key.
    process.env.NEXT_PUBLIC_TEST_MODE
      ? { key: "test", anonymous: true, kind: "user" }
      : // Otherwise, use an anonymous user with a stable key until we are logged in.
        // This prevents too many users from being created in LaunchDarkly.
        { key: "user", anonymous: true, kind: "user" },
    { ldOptions: { logger: basicLogger({ level: "error" }) } },
  );
  return ldProvider;
}

export function MaybeLaunchDarklyProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [accessToken] = useAccessToken();

  return accessToken ? (
    <LaunchDarklyProvider>{children}</LaunchDarklyProvider>
  ) : (
    <>{children}</>
  );
}

export function LaunchDarklyConsumer({
  children,
}: {
  children: React.ReactElement;
}) {
  // Null outside the provider, such as on unauthenticated pages.
  const client = useContext(LDReactContext)?.client;
  const [context] = useGlobalLDContext();
  const [, setIdentified] = useLaunchDarklyIdentified();
  useEffect(() => {
    if (!client) {
      setIdentified(undefined);
      return;
    }
    // Don't identify users in test mode
    if (process.env.NEXT_PUBLIC_TEST_MODE) {
      setIdentified(launchDarklyContextKey(context));
      return;
    }
    if (!context) {
      return;
    }
    let isCurrent = true;
    // Resolves with a status instead of rejecting, so failures and timeouts
    // also end the wait.
    void client.identify(context, { sheddable: true }).then(() => {
      if (isCurrent) {
        setIdentified(launchDarklyContextKey(context));
      }
    });
    return () => {
      isCurrent = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, JSON.stringify(context)]);
  return children;
}
