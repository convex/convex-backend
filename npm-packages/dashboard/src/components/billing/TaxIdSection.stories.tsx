import { Meta, StoryObj } from "@storybook/nextjs";
import { fn } from "storybook/test";
import { Sheet } from "@ui/Sheet";
import { TaxIdSection } from "./TaxIdSection";

const meta = {
  component: TaxIdSection,
  render: (args) => (
    // Render inside a Sheet like it appears on the billing page, between the
    // billing address and the payment method.
    <Sheet className="flex flex-col gap-4">
      <h4>Billing Address</h4>
      <hr />
      <TaxIdSection {...args} />
      <hr />
      <h4>Payment Method</h4>
    </Sheet>
  ),
  args: {
    canUpdate: true,
    onUpdate: fn(async () => {}),
    onRequestPastInvoiceUpdate: fn(),
  },
  parameters: { a11y: { test: "todo" } },
} satisfies Meta<typeof TaxIdSection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EuVat: Story = {
  args: {
    taxId: { country: "DE", type: "eu_vat", value: "DE123456789" },
  },
};

export const NoTaxId: Story = {
  args: { taxId: null },
};

export const InvalidOnSave: Story = {
  args: {
    taxId: { country: "DE", type: "eu_vat", value: "DE123456789" },
    onUpdate: fn(async () => {
      throw {
        code: "InvalidTaxId",
        message: "Enter a value like DE123456789.",
      };
    }),
  },
};
