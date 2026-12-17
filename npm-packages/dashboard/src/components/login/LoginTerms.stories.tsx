import { Meta, StoryObj } from "@storybook/nextjs";
import { LoginLayout } from "layouts/LoginLayout";
import { LoginTerms } from "./LoginTerms";

const meta = {
  component: LoginTerms,
  parameters: { layout: "fullscreen" },
  args: {
    optInsToAccept: [{ optIn: { tos: "v1" }, message: "Terms of Service" }],
  },
  render: (args) => (
    <div className="h-screen">
      <LoginLayout>
        <LoginTerms {...args} />
      </LoginLayout>
    </div>
  ),
} satisfies Meta<typeof LoginTerms>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
