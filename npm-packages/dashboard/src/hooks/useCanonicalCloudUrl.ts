import { useQuery } from "convex/react";
import { useContext, useEffect } from "react";
import { createGlobalState } from "react-use";
import udfs from "@common/udfs";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";

// The header renders outside the deployment providers, so the page hands it the
// canonical URL to avoid a second WebSocket connection to the deployment.
const useCanonicalCloudUrlState = createGlobalState<{
  deploymentName: string;
  url: string;
}>();

export function useCanonicalCloudUrl(deploymentName: string) {
  const [canonical] = useCanonicalCloudUrlState();
  return canonical?.deploymentName === deploymentName
    ? canonical.url
    : undefined;
}

export function useReportCanonicalCloudUrl(deploymentName?: string) {
  const [, setCanonical] = useCanonicalCloudUrlState();
  const { useIsOperationAllowed } = useContext(DeploymentInfoContext);
  const canViewData = useIsOperationAllowed("ViewData");
  // Skip the system UDF when the member can't view data; otherwise the
  // query throws and the error escapes React's error boundary on the
  // next WebSocket notify (uncatchable in userland).
  const url = useQuery(
    udfs.convexCloudUrl.default,
    canViewData ? undefined : "skip",
  );
  useEffect(() => {
    if (deploymentName !== undefined && url !== undefined) {
      setCanonical({ deploymentName, url });
    }
  }, [deploymentName, url, setCanonical]);
}
