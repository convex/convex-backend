import { Meta, StoryObj } from "@storybook/nextjs";
import { fn } from "storybook/test";
import { generatedDataModelWithSchema } from "@common/features/functionRunner/lib/queryEditorFiles";
import { QueryEditor } from "./QueryEditor";

const meta = {
  component: QueryEditor,
  args: {
    code: `export default query({
  handler: async (ctx) => {
    const fellowship = await ctx.db.query("fellowship").take(9);
    console.log("Members:", fellowship.length);
    return fellowship.map((member) => member.nmae);
  },
});
`,
    onChange: fn(),
    onRun: fn(),
    files: {
      "/_generated/dataModel.d.ts": generatedDataModelWithSchema,
      "/schema.ts": `import { defineSchema, defineTable } from "./convex/server";
import { v } from "./convex/values";

export default defineSchema({
  fellowship: defineTable({ name: v.string(), race: v.string() }),
});
`,
    },
  },
  render: (args) => (
    <div className="h-64 rounded-sm border">
      <QueryEditor {...args} />
    </div>
  ),
} satisfies Meta<typeof QueryEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
