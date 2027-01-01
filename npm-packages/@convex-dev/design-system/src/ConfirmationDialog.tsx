import React, { ReactNode, useEffect, useState } from "react";
import { CheckIcon, CopyIcon, Cross2Icon } from "@radix-ui/react-icons";
import { TextInput } from "@ui/TextInput";
import { Button } from "@ui/Button";
import { Modal } from "@ui/Modal";
import { copyText } from "@ui/copyText";

export function ConfirmationDialog({
  onClose,
  onBeforeClose,
  onConfirm,
  validationText,
  confirmText,
  dialogTitle,
  dialogBody,
  disableCancel = false,
  disableConfirm = false,
  variant = "danger",
  error,
}: {
  onClose: () => void;
  onBeforeClose?: () => boolean;
  onConfirm: () => Promise<void>;
  disableCancel?: boolean;
  disableConfirm?: boolean;
  confirmText: string;
  validationText?: string;
  dialogTitle: ReactNode;
  dialogBody: ReactNode;
  variant?: "primary" | "danger" | "neutral" | "unstyled";
  error?: ReactNode;
}) {
  const [validation, setValidation] = useState("");
  const [isConfirming, setIsConfirming] = useState(false);

  const handleConfirm = async () => {
    setIsConfirming(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // Do nothing on error. HTTP errors get handled by the useMutation hook.
    } finally {
      setIsConfirming(false);
    }
  };

  const isValidationMissing =
    validationText !== undefined &&
    validation.trim().toLowerCase() !== validationText.trim().toLowerCase();
  const disabled = disableConfirm || isConfirming || isValidationMissing;

  return (
    <Modal
      title={dialogTitle}
      onClose={onClose}
      onBeforeClose={onBeforeClose}
      size="sm"
    >
      <div className="pb-3">
        {dialogBody}{" "}
        {validationText && (
          <>
            <div className="mt-4 text-sm">
              Type <CopyableValidationText text={validationText} /> to confirm.
            </div>
            <TextInput
              id="validation"
              aria-label={`Enter ${validationText} to continue`}
              labelHidden
              onKeyDown={(e) =>
                e.key === "Enter" && !disabled && handleConfirm()
              }
              autoFocus
              outerClassname="mt-4"
              placeholder={validationText}
              onChange={(event) => setValidation(event.target.value)}
              value={validation}
              error={error}
            />
          </>
        )}
      </div>
      <div className="flex w-full gap-2">
        <div className="grow">&nbsp;</div>
        <Button
          variant="neutral"
          onClick={() => {
            if (!onBeforeClose || onBeforeClose()) {
              onClose();
            }
          }}
          disabled={disableCancel}
        >
          Cancel
        </Button>
        <Button
          data-testid="confirm-button"
          disabled={disabled}
          onClick={handleConfirm}
          loading={isConfirming}
          variant={variant}
        >
          {confirmText}
        </Button>
      </div>
    </Modal>
  );
}

function CopyableValidationText({ text }: { text: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    if (copyState === "idle") return;
    const timeout = setTimeout(() => setCopyState("idle"), 1500);
    return () => clearTimeout(timeout);
  }, [copyState]);

  return (
    <Button
      variant="unstyled"
      onClick={async () => {
        try {
          await copyText(text);
          setCopyState("copied");
        } catch {
          setCopyState("failed");
        }
      }}
      aria-label={
        copyState === "copied"
          ? "Copied"
          : copyState === "failed"
            ? "Couldn't copy, type the text instead"
            : `Copy "${text}"`
      }
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 align-middle font-mono text-xs text-content-primary transition-colors hover:bg-background-tertiary"
    >
      <span className="text-left break-all">{text}</span>
      {copyState === "copied" ? (
        <CheckIcon className="size-3.5 shrink-0 text-content-success" />
      ) : copyState === "failed" ? (
        <Cross2Icon className="size-3.5 shrink-0 text-content-errorSecondary" />
      ) : (
        <CopyIcon className="size-3 shrink-0 text-content-secondary" />
      )}
    </Button>
  );
}
