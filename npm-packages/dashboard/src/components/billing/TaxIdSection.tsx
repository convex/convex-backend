import { useState } from "react";
import { useFormik } from "formik";
import { Button } from "@ui/Button";
import { Combobox } from "@ui/Combobox";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { TextInput } from "@ui/TextInput";
import { TaxIdArgs, TaxIdResponse, TaxIdType } from "generatedApi";
import { permissionDeniedTip } from "elements/permissionDeniedTip";

const TAX_ID_TYPE_LABELS: Record<TaxIdType, string> = {
  eu_vat: "EU VAT",
  gb_vat: "UK VAT",
  au_abn: "Australian ABN",
  ca_bn: "Canadian BN",
  ca_gst_hst: "Canadian GST/HST",
};

const TAX_ID_TYPE_OPTIONS = Object.entries(TAX_ID_TYPE_LABELS).map(
  ([value, label]) => ({ value: value as TaxIdType, label }),
);

function isSupportedType(type: string): type is TaxIdType {
  return type in TAX_ID_TYPE_LABELS;
}

// Support can set any of Orb's tax ID types, which are snake_case codes
// prefixed by region, such as "bg_uic"; upper-casing them gives the label Orb
// prints on invoices.
function taxIdTypeLabel(type: string) {
  return isSupportedType(type)
    ? TAX_ID_TYPE_LABELS[type]
    : type.toUpperCase().replaceAll("_", " ");
}

export function TaxIdSection({
  taxId,
  canUpdate,
  onUpdate,
  onRequestPastInvoiceUpdate,
}: {
  taxId?: TaxIdResponse | null;
  canUpdate: boolean | undefined;
  onUpdate: (taxId: TaxIdArgs | null) => Promise<unknown>;
  onRequestPastInvoiceUpdate?: () => void;
}) {
  const [showForm, setShowForm] = useState(false);
  const [showRemoveConfirmation, setShowRemoveConfirmation] = useState(false);
  const formState = useFormik<{ type: TaxIdType | null; value: string }>({
    initialValues:
      taxId && isSupportedType(taxId.type)
        ? { type: taxId.type, value: taxId.value }
        : { type: null, value: "" },
    onSubmit: async ({ type, value }, form) => {
      if (type === null) {
        return;
      }
      try {
        await onUpdate({ type, value });
        setShowForm(false);
      } catch (error: any) {
        form.setErrors({ value: error.message });
      }
    },
    enableReinitialize: true,
  });

  const [removeError, setRemoveError] = useState<string>();
  // ConfirmationDialog stays open when this throws, so the error shows there.
  const remove = async () => {
    try {
      await onUpdate(null);
    } catch (error: any) {
      setRemoveError(error.message);
      throw error;
    }
  };

  const permissionTip =
    canUpdate === false &&
    permissionDeniedTip(
      "You do not have permission to update the tax ID.",
      "billing:taxId:update",
    );

  return (
    <div className="flex flex-col gap-4">
      <h4>Tax ID</h4>
      {!showForm ? (
        <>
          <div className="text-sm">
            {taxId ? (
              <div>
                <span className="text-content-secondary">
                  {taxIdTypeLabel(taxId.type)}
                </span>{" "}
                <span className="font-semibold">{taxId.value}</span>
              </div>
            ) : (
              <div>No tax ID on file.</div>
            )}
          </div>
          <div className="flex gap-2">
            <Button
              onClick={() => setShowForm(true)}
              disabled={canUpdate !== true}
              variant="neutral"
              tip={permissionTip}
            >
              {taxId ? "Change tax ID" : "Add tax ID"}
            </Button>
            {taxId && (
              <Button
                variant="danger"
                onClick={() => {
                  setRemoveError(undefined);
                  setShowRemoveConfirmation(true);
                }}
                disabled={canUpdate !== true}
                tip={permissionTip}
              >
                Remove tax ID
              </Button>
            )}
          </div>
          {showRemoveConfirmation && (
            <ConfirmationDialog
              onClose={() => setShowRemoveConfirmation(false)}
              onConfirm={remove}
              confirmText="Remove"
              dialogTitle="Remove tax ID"
              dialogBody={
                <>
                  Are you sure you want to remove the tax ID?
                  {removeError && (
                    <p className="mt-2 text-sm text-content-error">
                      {removeError}
                    </p>
                  )}
                </>
              }
            />
          )}
          {taxId && onRequestPastInvoiceUpdate && (
            <Button
              variant="unstyled"
              // eslint-disable-next-line no-restricted-syntax -- link-styled in-app action, not a navigation Link
              className="w-fit text-sm text-content-link underline decoration-content-link/40 underline-offset-2 hover:decoration-content-link"
              onClick={onRequestPastInvoiceUpdate}
            >
              Request an update to past invoices
            </Button>
          )}
        </>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            formState.handleSubmit();
          }}
        >
          <div className="flex max-w-64 flex-col gap-4">
            <div className="flex flex-col gap-1">
              <Combobox
                label="Type"
                labelHidden={false}
                options={TAX_ID_TYPE_OPTIONS}
                selectedOption={formState.values.type}
                setSelectedOption={async (type) => {
                  formState.setErrors({});
                  await formState.setFieldValue("type", type);
                }}
                placeholder="Select a type"
                disableSearch
              />
            </div>
            <TextInput
              id="value"
              label="Number"
              value={formState.values.value}
              onChange={(e) => {
                formState.setErrors({});
                formState.handleChange(e);
              }}
              error={formState.errors.value}
            />
          </div>
          <p className="text-sm text-content-secondary">
            Changes apply to future invoices. Contact support to update past
            invoices.
          </p>
          <div className="flex gap-2">
            <Button
              type="submit"
              disabled={!formState.dirty || formState.values.type === null}
              loading={formState.isSubmitting}
            >
              Save tax ID
            </Button>
            <Button
              type="button"
              variant="neutral"
              onClick={() => {
                formState.resetForm();
                setShowForm(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
