import { Meta, StoryObj } from "@storybook/nextjs";
import { mocked } from "storybook/test";
import {
  AuditLogEventResponse,
  PlatformDeployKeyResponse,
  PlatformDeploymentResponse,
} from "@convex-dev/platform/managementApi";
import { MemberResponse, TeamResponse } from "generatedApi";
import { AuditLogAction } from "api/auditLog";
import { AuditLogItem } from "./AuditLogItem";
import { Sheet } from "@ui/Sheet";
import { useCurrentTeam } from "api/teams";
import { useDeploymentByName } from "api/deployments";
import { useProjectById } from "api/projects";
import { usePreviewDeployKeys } from "api/accessTokens";

const team: TeamResponse = {
  id: 1,
  slug: "team-slug",
  name: "Team Name",
  creator: 1,
  suspended: false,
  referralCode: "TEAM123",

  referredBy: null,
};

const member: MemberResponse = {
  id: 1,
  name: "John Doe",
  email: "member@convex.dev",
};

const meta = {
  component: AuditLogItem,
  args: {
    team,
    memberId: 1,
    members: [member],
  },
  decorators: [
    (Story) => (
      <Sheet>
        <Story />
      </Sheet>
    ),
  ],
} satisfies Meta<typeof AuditLogItem>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SpendingLimitChange: Story = {
  args: {
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "billing:spendingLimit:update" as AuditLogAction,
      actor: { kind: "member", member_id: 1 },
      metadata: {
        previous: {
          warningThresholdCents: 500_00,
          disableThresholdCents: 1000_00,
          state: "Running",
        },
        current: {
          warningThresholdCents: 5000_00,
          disableThresholdCents: 10000_00,
          state: "Running",
        },
      },
    } as unknown as AuditLogEventResponse,
  },
};

export const SpendingLimitChangeAddAndRemove: Story = {
  args: {
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "billing:spendingLimit:update" as AuditLogAction,
      actor: { kind: "member", member_id: 1 },
      metadata: {
        previous: {
          disableThresholdCents: null,
          warningThresholdCents: 0,
          state: "Running",
        },
        current: {
          disableThresholdCents: 3200_00,
          warningThresholdCents: null,
          state: "Running",
        },
      },
    } as unknown as AuditLogEventResponse,
  },
};

export const SpendingLimitChangeOnlyOneValue: Story = {
  args: {
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "billing:spendingLimit:update" as AuditLogAction,
      actor: { kind: "member", member_id: 1 },
      metadata: {
        previous: {
          disableThresholdCents: 12345_00,
          warningThresholdCents: null,
          state: "Running",
        },
        current: {
          disableThresholdCents: 54321_00,
          warningThresholdCents: null,
          state: "Running",
        },
      },
    } as unknown as AuditLogEventResponse,
  },
};

const project = {
  id: 7,
  teamId: team.id,
  name: "Example App",
  slug: "example-app",
  createTime: 0,
};

const prodDeployment: PlatformDeploymentResponse = {
  id: 12,
  name: "musical-otter-456",
  deploymentType: "prod",
  kind: "cloud",
  isDefault: true,
  projectId: project.id,
  creator: 1,
  createTime: 0,
  class: "s256",
  deploymentUrl: "https://musical-otter-456.convex.cloud",
  reference: "production",
  region: "aws-us-east-1",
};

const deployKey = (id: number, name: string): PlatformDeployKeyResponse => ({
  id,
  name,
  creator: 1,
  creationTime: 0,
  allowedActions: [],
});

function mockDeployKeyLookups() {
  mocked(useCurrentTeam).mockReturnValue(team);
  mocked(useDeploymentByName).mockImplementation((deploymentName) => ({
    deployment:
      deploymentName === prodDeployment.name ? prodDeployment : undefined,
    notFound: false,
    error: undefined,
  }));
  mocked(useProjectById).mockImplementation((projectId) => ({
    project:
      projectId === project.id
        ? (project as ReturnType<typeof useProjectById>["project"])
        : undefined,
    isLoading: false,
    error: undefined,
  }));
  mocked(usePreviewDeployKeys).mockImplementation((projectId) =>
    projectId === project.id
      ? [deployKey(42, "hosting-preview-builds")]
      : undefined,
  );
}

export const DeployKeyActor: Story = {
  beforeEach: mockDeployKeyLookups,
  args: {
    memberId: null,
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "deployment:backups:create" as AuditLogAction,
      actor: { kind: "token", member_id: null, token_id: 41 },
      metadata: {
        current: { sourceDeploymentName: prodDeployment.name },
      },
    } as unknown as AuditLogEventResponse,
  },
};

export const PreviewDeployKeyActor: Story = {
  beforeEach: mockDeployKeyLookups,
  args: {
    memberId: null,
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "deployment:create" as AuditLogAction,
      actor: { kind: "token", member_id: null, token_id: 42 },
      metadata: {
        noun: "deployment",
        current: {
          name: "happy-panda-789",
          deploymentType: "preview",
          projectId: project.id,
          reference: "preview/feature-branch",
        },
      },
    } as unknown as AuditLogEventResponse,
  },
};

export const UnresolvedDeployKeyActor: Story = {
  beforeEach: mockDeployKeyLookups,
  args: {
    memberId: null,
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "deployment:backups:create" as AuditLogAction,
      actor: { kind: "token", member_id: null, token_id: 0 },
      metadata: {
        current: { sourceDeploymentName: prodDeployment.name },
      },
    } as unknown as AuditLogEventResponse,
  },
};

export const AgentActor: Story = {
  beforeEach: mockDeployKeyLookups,
  args: {
    entry: {
      id: 1,
      createTime: new Date().toISOString(),
      action: "project:create" as AuditLogAction,
      actor: { kind: "member", member_id: 1 },
      metadata: {
        noun: "project",
        current: project,
        agentRegistrationId: "reg_1",
      },
    } as unknown as AuditLogEventResponse,
  },
};
