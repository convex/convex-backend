import { fn, mocked, userEvent, within } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/nextjs";
import {
  useCreateVanityDomain,
  useDeleteVanityDomain,
  useValidateVanityDomains,
} from "api/vanityDomains";
import { useDeployments } from "api/deployments";
import { useHasProjectAdminPermissions } from "api/roles";
import { flagDefaults, useLaunchDarkly } from "hooks/useLaunchDarkly";
import { CustomDomainsForm } from "./CustomDomains";

const deploymentName = "festive-capybara-729";

const meta = {
  component: CustomDomainsForm,
  args: {
    team: {
      id: 1,
      name: "Fellowship",
      slug: "fellowship",
      suspended: false,
      referralCode: "RAPGENIE01",
    },
    deployment: {
      id: 11,
      name: deploymentName,
      deploymentType: "prod" as const,
      kind: "cloud" as const,
      isDefault: true,
      projectId: 1,
      creator: 1,
      createTime: Date.now(),
      class: "s256",
      deploymentUrl: `https://${deploymentName}.convex.cloud`,
      reference: "production",
      region: "aws-us-east-1",
    },
    hasEntitlement: true,
    vanityDomains: [
      {
        domain: "api.rivendell.example",
        requestDestination: "convexCloud" as const,
        deploymentName,
        creationTime: 0,
        verificationTime: 1,
      },
    ],
  },
  parameters: { a11y: { test: "todo" } },
  decorators: [
    (Story) => (
      <div className="max-w-4xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CustomDomainsForm>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  beforeEach() {
    mocked(useCreateVanityDomain).mockReturnValue(fn());
    mocked(useDeleteVanityDomain).mockReturnValue(fn());
    mocked(useDeployments).mockReturnValue({
      deployments: [],
      isLoading: false,
    });
    mocked(useHasProjectAdminPermissions).mockReturnValue(true);
  },
};

export const WithValidationError: Story = {
  beforeEach() {
    mocked(useCreateVanityDomain).mockReturnValue(fn());
    mocked(useDeleteVanityDomain).mockReturnValue(fn());
    mocked(useDeployments).mockReturnValue({
      deployments: [],
      isLoading: false,
    });
    mocked(useHasProjectAdminPermissions).mockReturnValue(true);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Add Domain" }));
    const modal = within(canvasElement.ownerDocument.body);
    await userEvent.type(
      await modal.findByPlaceholderText("api.example.com"),
      "asdf",
    );
  },
};

export const UnverifiedDomain: Story = {
  args: {
    vanityDomains: [
      {
        domain: "rivendell.example",
        requestDestination: "convexSite" as const,
        deploymentName,
        creationTime: 0,
      },
    ],
  },
  beforeEach() {
    mocked(useCreateVanityDomain).mockReturnValue(fn());
    mocked(useDeleteVanityDomain).mockReturnValue(fn());
    mocked(useValidateVanityDomains).mockReturnValue(fn());
    mocked(useLaunchDarkly).mockReturnValue({
      ...flagDefaults,
      validateCustomDomains: true,
    });
    mocked(useDeployments).mockReturnValue({
      deployments: [],
      isLoading: false,
    });
    mocked(useHasProjectAdminPermissions).mockReturnValue(true);
  },
};

export const DevDeployment: Story = {
  args: {
    deployment: {
      ...meta.args.deployment,
      deploymentType: "dev" as const,
      isDefault: false,
      reference: "dev/frodo",
    },
  },
  beforeEach() {
    mocked(useCreateVanityDomain).mockReturnValue(fn());
    mocked(useDeleteVanityDomain).mockReturnValue(fn());
    mocked(useDeployments).mockReturnValue({
      deployments: [],
      isLoading: false,
    });
    mocked(useHasProjectAdminPermissions).mockReturnValue(true);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Add Domain" }));
  },
};
