import type { Meta, StoryObj } from "@storybook/nextjs";
import { Sheet } from "@ui/Sheet";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import {
  EnvironmentVariables,
  BaseEnvironmentVariable,
} from "./EnvironmentVariables";

const meta = {
  component: EnvironmentVariables,
  args: {
    updateEnvironmentVariables: fn(),
    hasAdminPermissions: true,
    initEnvVar: (envVar) => envVar,
    supportsSecrets: false,
    environmentVariables: [
      { name: "API_KEY", value: "sk_test_1234567890abcdef" },
      { name: "STRIPE_SECRET_KEY", value: "sk_test_abcdefghijklmnop" },
      { name: "AWS_ACCESS_KEY_ID", value: "AKIAIOSFODNN7EXAMPLE" },
      {
        name: "AWS_SECRET_ACCESS_KEY",
        value: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
      {
        name: "SENDGRID_API_KEY",
        value: "SG.1234567890abcdefghijklmnopqrstuvwxyz",
      },
      { name: "JWT_SECRET", value: "super-secret-jwt-key-that-should-be-long" },
      { name: "GITHUB_CLIENT_ID", value: "Iv1.1234567890abcdef" },
    ],
  },
  render: (args) => (
    <Sheet>
      <EnvironmentVariables {...args} />
    </Sheet>
  ),
} satisfies Meta<typeof EnvironmentVariables<BaseEnvironmentVariable>>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  args: {
    environmentVariables: [],
  },
};

export const Loading: Story = {
  args: {
    environmentVariables: undefined,
  },
};

export const PasteMultipleNewVariables: Story = {
  args: {
    environmentVariables: [],
    updateEnvironmentVariables: fn().mockResolvedValue(true),
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await userEvent.click(canvas.getByRole("textbox", { name: "Name" }));
    await userEvent.paste("API_URL=https://api.example.com");

    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await userEvent.click(canvas.getAllByRole("textbox", { name: "Name" })[1]);
    await userEvent.paste("LOG_LEVEL=info");

    const names = canvas.getAllByRole("textbox", { name: "Name" });
    await expect(names).toHaveLength(2);
    await expect(names[0]).toHaveValue("API_URL");
    await expect(names[1]).toHaveValue("LOG_LEVEL");

    await userEvent.click(canvas.getByRole("button", { name: "Save All" }));
    await waitFor(() =>
      expect(args.updateEnvironmentVariables).toHaveBeenCalledWith(
        [
          { name: "API_URL", value: "https://api.example.com" },
          { name: "LOG_LEVEL", value: "info" },
        ],
        [],
        [],
      ),
    );
  },
};

export const PasteIntoFilledRow: Story = {
  args: {
    environmentVariables: [],
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await userEvent.click(canvas.getByRole("textbox", { name: "Name" }));
    await userEvent.paste("API_URL=https://api.example.com");

    await userEvent.click(canvas.getByRole("textbox", { name: "Name" }));
    await userEvent.paste("LOG_LEVEL=info");

    const names = canvas.getAllByRole("textbox", { name: "Name" });
    await expect(names).toHaveLength(2);
    await expect(names[0]).toHaveValue("API_URL");
    await expect(names[1]).toHaveValue("LOG_LEVEL");
  },
};

export const WithVariables: Story = {};

export const WithSecrets: Story = {
  args: {
    supportsSecrets: true,
    environmentVariables: [
      {
        name: "CLIENT_ORIGIN",
        value: "https://app.example.com",
        secret: false,
      },
      { name: "LEGACY_TOKEN", value: "set-before-secrets-existed" },
      { name: "OPENAI_API_KEY", value: "", secret: true },
      { name: "STRIPE_SECRET_KEY", value: "", secret: true },
    ],
    initialFormValues: [
      { name: "RESEND_API_KEY", value: "re_8fK2mQx71LzP", secret: true },
    ],
  },
};

export const SecretStates: Story = {
  args: {
    supportsSecrets: true,
    // The names say which state each variable is in. The three "edited"
    // ones are shown in that state once their Edit button is clicked.
    environmentVariables: [
      { name: "CONFIG_VARIABLE", value: "config-value", secret: false },
      { name: "SECRET_VARIABLE", value: "", secret: true },
      { name: "EXISTING_VARIABLE", value: "existing-value" },
      { name: "EDITED_CONFIG_VARIABLE", value: "config-value", secret: false },
      { name: "EDITED_SECRET_VARIABLE", value: "", secret: true },
      { name: "EDITED_EXISTING_VARIABLE", value: "existing-value" },
    ],
    initialFormValues: [{ name: "NEW_VARIABLE", value: "new-value" }],
  },
};

// Pasting a value that is clearly a credential picks Secret.
export const SecretPickedForCredential: Story = {
  args: {
    supportsSecrets: true,
    environmentVariables: [],
    initialFormValues: [{ name: "STRIPE_KEY", value: "" }],
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "Value" }));
    await userEvent.paste("sk_live_51Mabcdefghijklmnop");
    await waitFor(() =>
      expect(canvas.getByRole("radio", { name: "Secret" })).toBeChecked(),
    );
  },
};

// A value that looks like a credential, set to Config: a new variable and
// the edit form of a saved one.
export const ConfigWithCredential: Story = {
  args: {
    supportsSecrets: true,
    environmentVariables: [
      {
        name: "GITHUB_TOKEN",
        value: "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ012345",
        secret: false,
      },
    ],
    initialFormValues: [
      {
        name: "STRIPE_KEY",
        value: "sk_live_51Mabcdefghijklmnop",
        secret: false,
      },
    ],
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await expect(canvas.getAllByText(/looks like a credential/)).toHaveLength(
      2,
    );
  },
};

// Pasting a value that is clearly config picks Config.
export const ConfigPickedForConfigValue: Story = {
  args: {
    supportsSecrets: true,
    environmentVariables: [],
    initialFormValues: [{ name: "SITE_URL", value: "" }],
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "Value" }));
    await userEvent.paste("https://app.example.com");
    await waitFor(() =>
      expect(canvas.getByRole("radio", { name: "Config" })).toBeChecked(),
    );
  },
};

export const WithInitialFormValues: Story = {
  args: {
    initialFormValues: [
      { name: "NEW_VAR", value: "new_value" },
      { name: "", value: "" },
    ],
  },
};

export const WithWhitespaceValues: Story = {
  args: {
    environmentVariables: [],
    initialFormValues: [
      { name: "EMPTY_STRING", value: "" },
      { name: "LEADING_SPACE", value: "  value" },
      { name: "TRAILING_SPACE", value: "value  " },
      { name: "BOTH_SPACES", value: "  value  " },
      { name: "LINE_RETURNS", value: "hello\nworld" },
      { name: "INTERNAL_SPACES", value: "value with spaces" },
    ],
  },
};

export const WithQuotedValues: Story = {
  args: {
    environmentVariables: [],
    initialFormValues: [
      { name: "QUOTED_VALUE", value: '"value in quotes"' },
      { name: "SINGLE_QUOTED", value: "'value in single quotes'" },
      { name: "NORMAL_VALUE", value: "value without quotes" },
    ],
  },
};

export const NoAdminPermissions: Story = {
  args: {
    hasAdminPermissions: false,
  },
};

export const WithCopyFormattingWarnings: Story = {
  args: {
    environmentVariables: [
      { name: "CRLF_VAR_ONE", value: "line1\r\nline2" },
      { name: "CRLF_VAR_TWO", value: "line3\rline4" },
    ],
  },
};

// The edit form for each kind of variable: a new one, an existing config, and
// an existing secret.
export const Editing: Story = {
  args: {
    supportsSecrets: true,
    environmentVariables: [
      {
        name: "CLIENT_ORIGIN",
        value: "https://app.example.com",
        secret: false,
      },
      { name: "OPENAI_API_KEY", value: "", secret: true },
    ],
    initialFormValues: [{ name: "NEW_VAR", value: "new_value" }],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // CLIENT_ORIGIN's button first, then the only one left: the secret's.
    await userEvent.click(canvas.getAllByRole("button", { name: "Edit" })[0]);
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
  },
};

const secretOnly: BaseEnvironmentVariable[] = [
  { name: "OPENAI_API_KEY", value: "", secret: true },
];

// Saving a secret's edit form without a new value.
export const EditingSecretWithoutValue: Story = {
  args: { supportsSecrets: true, environmentVariables: secretOnly },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
  },
};

export const AtLimit: Story = {
  args: {
    environmentVariables: Array.from({ length: 100 }, (_, i) => ({
      name: `VAR_${i + 1}`,
      value: `value_${i + 1}`,
    })),
  },
};
