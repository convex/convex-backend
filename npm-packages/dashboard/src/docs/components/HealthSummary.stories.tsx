import type { Meta, StoryObj } from "@storybook/nextjs";
import { ConvexProvider } from "convex/react";
import { GenericId } from "convex/values";
import udfs from "@common/udfs";
import { mockConvexReactClient } from "@common/lib/mockConvexReactClient";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";
import { mockDeploymentInfo } from "@common/lib/mockDeploymentInfo";
import { DeploymentSummary } from "@common/features/health/components/DeploymentSummary";

const NOW = new Date("2026-08-01T14:25:00Z").getTime();
const HOUR = 60 * 60 * 1000;

const SERVER_VERSION = "1.36.0";

const mockClient = mockConvexReactClient()
  .registerQueryFake(udfs.deploymentEvents.lastPushEvent, () => ({
    _id: "a001" as GenericId<"_deployment_audit_log">,
    _creationTime: NOW - 2 * 24 * HOUR,
    action: "push_config" as const,
    member_id: BigInt(2),
    metadata: {} as never,
  }))
  .registerQueryFake(
    udfs.convexCloudUrl.default,
    () => "https://musical-otter-456.eu-west-1.convex.cloud",
  )
  .registerQueryFake(
    udfs.convexSiteUrl.default,
    () => "https://musical-otter-456.eu-west-1.convex.site",
  )
  .registerQueryFake(udfs.getVersion.default, () => SERVER_VERSION)
  .registerQueryFake(
    udfs.getSchemas.schemaValidationProgressByTable,
    () => null,
  )
  .registerQueryFake(udfs.indexes.backfilling, () => []);

const meta = {
  component: DeploymentSummary,
  args: {
    deployment: {
      id: 12,
      name: "musical-otter-456",
      deploymentType: "prod",
      kind: "cloud",
      isDefault: true,
      projectId: 7,
      creator: 1,
      createTime: NOW - 90 * 24 * HOUR,
      class: "s256",
      deploymentUrl: "https://musical-otter-456.eu-west-1.convex.cloud",
      reference: "production",
      region: "aws-eu-west-1",
    },
    teamSlug: "acme",
    projectSlug: "my-amazing-app",
    lastBackupTime: NOW - 5 * HOUR,
    teamMembers: [
      { id: 1, name: "Nicolas Ettlin", email: "nicolas@acme.dev" },
      { id: 2, name: "Ari Trakh", email: "ari@acme.dev" },
    ],
    regions: [
      { name: "aws-us-east-1", displayName: "US East (N. Virginia)" },
      { name: "aws-eu-west-1", displayName: "Europe (Ireland)" },
    ],
  },
  beforeEach: () => {
    const originalDateNow = Date.now;
    Date.now = () => NOW;

    // The summary looks up the latest `convex` release on npm to offer an
    // upgrade. Answer with the deployment's own version so the screenshot
    // doesn't change with every release.
    const originalFetch = window.fetch;
    window.fetch = async (input, init) =>
      String(input).startsWith("https://registry.npmjs.org/")
        ? new Response(JSON.stringify({ version: SERVER_VERSION }))
        : originalFetch(input, init);

    return () => {
      Date.now = originalDateNow;
      window.fetch = originalFetch;
    };
  },
  render: (args) => (
    <ConvexProvider client={mockClient}>
      <DeploymentInfoContext.Provider value={mockDeploymentInfo}>
        <DeploymentSummary {...args} />
      </DeploymentInfoContext.Provider>
    </ConvexProvider>
  ),
} satisfies Meta<typeof DeploymentSummary>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
