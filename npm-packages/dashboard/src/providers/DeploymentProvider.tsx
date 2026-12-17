import { ReactNode } from "react";
import { WaitForDeploymentApi } from "@common/lib/deploymentContext";
import { DeploymentInfoProvider } from "providers/DeploymentInfoProvider";
import { MaybeDeploymentApiProvider } from "providers/MaybeDeploymentApiProvider";

export function DeploymentProvider({
  children,
  deploymentName,
  deploymentUrl,
}: {
  children: ReactNode;
  deploymentName: string;
  deploymentUrl?: string;
}) {
  return (
    <DeploymentInfoProvider
      deploymentOverride={deploymentName}
      deploymentUrlOverride={deploymentUrl}
    >
      <MaybeDeploymentApiProvider deploymentOverride={deploymentName}>
        <WaitForDeploymentApi sizeClass="hidden">
          {children}
        </WaitForDeploymentApi>
      </MaybeDeploymentApiProvider>
    </DeploymentInfoProvider>
  );
}
