import {
  Form,
  Formik,
  FormikTouched,
  getIn,
  setIn,
  useFormikContext,
} from "formik";

import {
  ClipboardCopyIcon,
  InfoCircledIcon,
  EyeNoneIcon,
  EyeOpenIcon,
  GearIcon,
  LockClosedIcon,
  MinusCircledIcon,
  Pencil2Icon,
  PlusCircledIcon,
  ResetIcon,
} from "@radix-ui/react-icons";

import classNames from "classnames";
import React, {
  ClipboardEventHandler,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { Loading } from "@ui/Loading";
import { Callout } from "@ui/Callout";
import { Button } from "@ui/Button";
import { copyTextToClipboard, toast } from "@common/lib/utils";
import { TextInput } from "@ui/TextInput";
import { Tooltip } from "@ui/Tooltip";
import { SegmentedControl } from "@ui/SegmentedControl";
import { cn } from "@ui/cn";
import cloneDeep from "lodash/cloneDeep";
import { detectKind } from "@common/features/settings/lib/detectKind";
import { formatEnvValueForDotfile } from "./formatEnvValueForDotfile";

// Stands for a secret's value in .env text, as in `npx convex env list`.
const SECRET_ENV_VAR_PLACEHOLDER = "[Secret omitted]";

export const ENVIRONMENT_VARIABLES_ROW_CLASSES =
  "grid grid-cols-[minmax(0,1fr)_6.5rem] gap-x-4 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6.5rem]";
export const ENVIRONMENT_VARIABLE_NAME_COLUMN = "col-span-full md:col-span-1";
// With secrets, a Type column sits between Value and the actions. Each row is
// its own grid, so the column has a fixed width to stay aligned across rows.
const ENVIRONMENT_VARIABLES_ROW_WITH_TYPE_CLASSES =
  "grid grid-cols-[minmax(0,1fr)_4.75rem_6.5rem] gap-x-4 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.75rem_6.5rem]";

function rowClasses(supportsSecrets: boolean) {
  return supportsSecrets
    ? ENVIRONMENT_VARIABLES_ROW_WITH_TYPE_CLASSES
    : ENVIRONMENT_VARIABLES_ROW_CLASSES;
}

const ERROR_ENV_VAR_NOT_UNIQUE = "Environment variable name is not unique";

export type BaseEnvironmentVariable = {
  name: string;
  // Empty for a saved secret: the dashboard never receives its value.
  value: string;
  // true: secret (write-only). false: config, chosen explicitly.
  // undefined: saved before types existed. Shown as "—", and its value
  // masked until revealed. Saving a variable takes a choice.
  secret?: boolean;
};

const ERROR_SECRET_NEEDS_NEW_VALUE = "Enter a new value for this secret.";
const WARNING_CONFIG_LOOKS_LIKE_SECRET =
  "This looks like a credential. Config values are visible to everyone with access to this deployment.";

// Formik keeps touched state by index, so removing edits must remove their
// touched entries too, or the next edits inherit them.
// https://github.com/jaredpalmer/formik/issues/2059#issuecomment-612733378
function keepTouchedEdits<T extends BaseEnvironmentVariable>(
  touched: FormikTouched<FormState<T>>,
  keep: (index: number) => boolean,
): FormikTouched<FormState<T>> {
  const touchedEdits = Array.isArray(touched.editedVars)
    ? touched.editedVars
    : [];
  return {
    ...touched,
    editedVars: touchedEdits.filter((_, index) => keep(index)),
  };
}

const SECRET_NAME_FIXED_TIP =
  "A secret can’t be renamed. To rename it, add it again under the new name and delete this one.";

const ERROR_KIND_UNDECIDED = "Choose Config or Secret.";

type FormState<T extends BaseEnvironmentVariable> = {
  editedVars: {
    oldEnvVar: T;
    newEnvVar: T;
  }[];
  newVars: T[];
  deletedVars: T[];
};

type RenderSaveButton = (props: {
  isSubmitting: boolean;
  isValid: boolean;
  submitForm: () => Promise<unknown>;
}) => React.ReactNode;

// This is used for showing both deployment environment variables and project level environment variables
export function EnvironmentVariables<T extends BaseEnvironmentVariable>({
  environmentVariables,
  updateEnvironmentVariables,
  initialFormValues,
  hasAdminPermissions,
  disabledTip,
  canCreate,
  canEdit,
  canDelete,
  disabledTipForCreate,
  disabledTipForEdit,
  disabledTipForDelete,
  onEnvironmentVariablesAdded,
  renderDisplayExtra,
  renderEditExtra,
  renderSaveButton,
  validateNameUniqueness = defaultValidateNameUniqueness,
  initEnvVar,
  envVarKey,
  supportsSecrets,
}: {
  renderSaveButton?: RenderSaveButton;
  environmentVariables: Array<T> | undefined;
  initialFormValues?: Array<T>;
  /** Returns true after saving, or false to preserve pending edits. */
  updateEnvironmentVariables: (
    creations: T[],
    modifications: { oldEnvVar: T; newEnvVar: T }[],
    deletions: T[],
  ) => Promise<boolean>;
  /** Default gate for create/edit/delete; per-action props below override
   *  it when the underlying actions need distinct grants (e.g. project
   *  defaults split into `:create` / `:update` / `:delete`). */
  hasAdminPermissions: boolean;
  /** Overrides the default disabled-button tips when the member can't
   *  manage env vars. Pass a `permissionDeniedTip(...)` result here to
   *  surface the missing role action; omit for the project-defaults
   *  caller (which falls back to a plain string). */
  disabledTip?: React.ReactNode;
  canCreate?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  disabledTipForCreate?: React.ReactNode;
  disabledTipForEdit?: React.ReactNode;
  disabledTipForDelete?: React.ReactNode;
  onEnvironmentVariablesAdded?: (count: number) => void;
  /** Render content below the name when displaying (not editing) */
  renderDisplayExtra?: (props: { envVar: T }) => React.ReactNode;
  /** Render content below the form fields when editing */
  renderEditExtra?: (props: {
    formKey: string; // e.g. "newVars[0]"
    envVar: T;
  }) => React.ReactNode;
  /**
   * Override uniqueness validation
   *
   * By default, duplicate names are always errors.
   *
   * DefaultEnvironmentVariables overrides this to allow duplicates
   * with non-overlapping deployment types.
   */
  validateNameUniqueness?: (
    allVariables: Array<{ name: string; formKey: string; envVar: T }>,
    environmentVariables: Array<T> | undefined,
  ) => Record<string, string>;
  /** Creates a new env var object (useful for adding extra fields) */
  initEnvVar: (envVar: { name: string; value: string }) => T;
  /** Key used to uniquely identify a saved row */
  envVarKey?: (envVar: T) => string;
  /** Offers the Config / Secret choice and hides the values of secrets. */
  supportsSecrets: boolean;
}) {
  const initialValues: FormState<T> = {
    editedVars: [],
    newVars: initialFormValues ?? [],
    deletedVars: [],
  };
  const initialTouched = {
    newVars: initialValues.newVars.map(({ name, value }) =>
      name !== "" || value !== ""
        ? ({ name: true, value: true } as FormikTouched<T>)
        : ({} as FormikTouched<T>),
    ),
  } as FormikTouched<FormState<T>>;

  return (
    <Formik
      enableReinitialize
      initialValues={initialValues}
      initialTouched={initialTouched}
      onSubmit={async (values, helpers) => {
        const saved = await updateEnvironmentVariables(
          values.newVars,
          values.editedVars,
          values.deletedVars,
        );
        // Cancellation preserves pending edits for the next submission.
        if (!saved) return;
        const createdCount = values.newVars.length;
        if (createdCount > 0) {
          onEnvironmentVariablesAdded?.(createdCount);
        }
        helpers.resetForm({});
      }}
      validate={(values) => {
        const errors: Record<string, string> = {};

        // Collect all variables for uniqueness validation
        const uneditedVars =
          environmentVariables?.filter(
            (v) =>
              !values.editedVars.some((edited) => edited.oldEnvVar === v) &&
              !values.deletedVars.some((deleted) => deleted === v),
          ) ?? [];

        const allVariablesForUniqueness: Array<{
          name: string;
          formKey: string;
          envVar: T;
        }> = [
          ...uneditedVars.map((envVar, index) => ({
            name: envVar.name,
            formKey: `uneditedVars[${index}]`,
            envVar,
          })),
          ...values.editedVars.map((editedVar, index) => ({
            name: editedVar.newEnvVar.name,
            formKey: `editedVars[${index}].newEnvVar`,
            envVar: editedVar.newEnvVar,
          })),
          ...values.newVars.map((envVar, index) => ({
            name: envVar.name,
            formKey: `newVars[${index}]`,
            envVar,
          })),
        ];

        // Use pluggable uniqueness validation
        const uniquenessErrors = validateNameUniqueness(
          allVariablesForUniqueness,
          environmentVariables,
        );
        Object.assign(errors, uniquenessErrors);

        // Validate individual field values
        const variablesToValidate: {
          value: T;
          key: string;
        }[] = [
          ...values.editedVars.map((editedVar, index) => ({
            value: editedVar.newEnvVar,
            key: `editedVars[${index}].newEnvVar`,
          })),
          ...values.newVars.map((value, index) => ({
            value,
            key: `newVars[${index}]`,
          })),
        ];
        variablesToValidate.forEach(({ value, key }) => {
          try {
            EnvVarName.parse(value.name);
          } catch (err) {
            if (err instanceof z.ZodError) {
              errors[`${key}.name`] = err.issues[0].message;
            }
          }

          try {
            EnvVarValue.parse(value.value);
          } catch (err) {
            if (err instanceof z.ZodError) {
              errors[`${key}.value`] = err.issues[0].message;
            }
          }
        });

        // An existing secret set to "" most likely means the new value was
        // forgotten. Setting a secret to "" on purpose is still possible
        // from the CLI. A secret switched to config may be set to "", like
        // any config.
        values.editedVars.forEach(({ oldEnvVar, newEnvVar }, index) => {
          if (
            oldEnvVar.secret &&
            newEnvVar.secret !== false &&
            newEnvVar.value === ""
          ) {
            errors[`editedVars[${index}].newEnvVar.value`] =
              ERROR_SECRET_NEEDS_NEW_VALUE;
          }
        });

        if (supportsSecrets) {
          variablesToValidate.forEach(({ value, key }) => {
            if (value.secret === undefined) {
              errors[`${key}.secret`] = ERROR_KIND_UNDECIDED;
            }
          });
        }

        return errors;
      }}
    >
      <EnvironmentVariablesForm
        environmentVariables={environmentVariables}
        canCreate={canCreate ?? hasAdminPermissions}
        canEdit={canEdit ?? hasAdminPermissions}
        canDelete={canDelete ?? hasAdminPermissions}
        disabledTipForCreate={disabledTipForCreate ?? disabledTip}
        disabledTipForEdit={disabledTipForEdit ?? disabledTip}
        disabledTipForDelete={disabledTipForDelete ?? disabledTip}
        renderDisplayExtra={renderDisplayExtra}
        renderEditExtra={renderEditExtra}
        renderSaveButton={renderSaveButton}
        initEnvVar={initEnvVar}
        envVarKey={envVarKey}
        supportsSecrets={supportsSecrets}
      />
    </Formik>
  );
}

function EnvironmentVariablesForm<T extends BaseEnvironmentVariable>({
  environmentVariables,
  canCreate,
  canEdit,
  canDelete,
  disabledTipForCreate,
  disabledTipForEdit,
  disabledTipForDelete,
  renderDisplayExtra,
  renderEditExtra,
  renderSaveButton,
  initEnvVar,
  envVarKey,
  supportsSecrets,
}: {
  renderSaveButton?: RenderSaveButton;
  environmentVariables: Array<T> | undefined;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  disabledTipForCreate?: React.ReactNode;
  disabledTipForEdit?: React.ReactNode;
  disabledTipForDelete?: React.ReactNode;
  renderDisplayExtra?: (props: { envVar: T }) => React.ReactNode;
  renderEditExtra?: (props: { formKey: string; envVar: T }) => React.ReactNode;
  initEnvVar: (envVar: { name: string; value: string }) => T;
  envVarKey: ((envVar: T) => string) | undefined;
  supportsSecrets: boolean;
}) {
  const formState = useFormikContext<FormState<T>>();

  // Remove elements from editedVars/deletedVars that refer to variables that
  // don’t exist anymore. This can be caused by a realtime update
  // of `environmentVariables` (see CX-5439).
  const prevEnvironmentVariables = useRef<Array<T> | undefined>(undefined);
  useEffect(() => {
    if (
      !environmentVariables ||
      prevEnvironmentVariables.current === environmentVariables
    )
      return;
    prevEnvironmentVariables.current = environmentVariables;

    const oldEditedVars = formState.values.editedVars;
    const oldDeletedVars = formState.values.deletedVars;
    if (oldEditedVars.length === 0 && oldDeletedVars.length === 0) return;

    const existingEnvironmentVariables = new Set(
      environmentVariables.map(({ name }) => name),
    );

    const keptEdits = oldEditedVars.map((v) =>
      existingEnvironmentVariables.has(v.oldEnvVar.name),
    );
    const newEditedVars = oldEditedVars.filter((_, index) => keptEdits[index]);
    if (newEditedVars.length !== oldEditedVars.length) {
      void formState.setFieldValue("editedVars", newEditedVars);
      const { touched } = formState;
      setTimeout(() =>
        formState.setTouched(
          keepTouchedEdits(touched, (index) => keptEdits[index]),
        ),
      );
    }

    const newDeletedVars = oldDeletedVars.filter((v) =>
      existingEnvironmentVariables.has(v.name),
    );
    if (newDeletedVars.length !== oldDeletedVars.length) {
      void formState.setFieldValue("deletedVars", newDeletedVars);
    }
  }, [environmentVariables, formState]);

  return (
    <Form className="flex flex-col [--env-var-contents-height:2.125rem]">
      {environmentVariables === undefined ? (
        <EnvironmentVariablesSkeleton supportsSecrets={supportsSecrets} />
      ) : (
        <>
          <div className="divide-y divide-border-transparent">
            {(environmentVariables.length > 0 ||
              formState.values.newVars.length > 0) && (
              <div
                className={classNames(
                  rowClasses(supportsSecrets),
                  "hidden md:grid mb-0.5",
                )}
              >
                <div
                  className={`flex flex-col gap-1 ${ENVIRONMENT_VARIABLE_NAME_COLUMN}`}
                >
                  <span className="text-sm text-content-secondary">Name</span>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-sm text-content-secondary">Value</span>
                </div>
                {supportsSecrets && <EnvVarTypeHeader />}
              </div>
            )}
            {environmentVariables?.map((value) => (
              <EnvironmentVariableListItem
                key={envVarKey ? envVarKey(value) : value.name}
                environmentVariable={value}
                canEdit={canEdit}
                canDelete={canDelete}
                disabledTipForEdit={disabledTipForEdit}
                disabledTipForDelete={disabledTipForDelete}
                renderDisplayExtra={renderDisplayExtra}
                renderEditExtra={renderEditExtra}
                supportsSecrets={supportsSecrets}
              />
            ))}
          </div>

          <NewEnvVars
            existingEnvVars={environmentVariables}
            canCreate={canCreate}
            disabledTipForCreate={disabledTipForCreate}
            renderEditExtra={renderEditExtra}
            renderSaveButton={renderSaveButton}
            initEnvVar={initEnvVar}
            supportsSecrets={supportsSecrets}
          />
        </>
      )}
    </Form>
  );
}

function EnvironmentVariablesSkeleton({
  supportsSecrets,
}: {
  supportsSecrets: boolean;
}) {
  return (
    <div className="divide-y divide-border-transparent">
      <div
        className={classNames(
          rowClasses(supportsSecrets),
          "hidden md:grid mb-0.5",
        )}
      >
        <span className="text-sm text-content-secondary">Name</span>
        <span className="text-sm text-content-secondary">Value</span>
        {supportsSecrets && <EnvVarTypeHeader />}
      </div>
      {["w-40", "w-56", "w-32"].map((nameWidth) => (
        <div key={nameWidth} className={rowClasses(supportsSecrets)}>
          <div
            className={`flex h-(--env-var-contents-height) items-center ${ENVIRONMENT_VARIABLE_NAME_COLUMN}`}
          >
            <Loading
              fullHeight={false}
              className={`h-4 max-w-full bg-neutral-1 dark:bg-neutral-9 ${nameWidth}`}
            />
          </div>
          <div className="flex h-(--env-var-contents-height) items-center">
            <Loading
              fullHeight={false}
              className="h-4 w-36 max-w-full bg-neutral-1 dark:bg-neutral-9"
            />
          </div>
          {supportsSecrets && (
            <div className="flex h-(--env-var-contents-height) items-center">
              <Loading
                fullHeight={false}
                className="h-4 w-14 max-w-full bg-neutral-1 dark:bg-neutral-9"
              />
            </div>
          )}
          <div className="flex h-(--env-var-contents-height) items-center justify-end">
            <Loading
              fullHeight={false}
              className="h-7 w-full rounded-md bg-neutral-1 dark:bg-neutral-9"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

// Default uniqueness validator - any duplicate name is an error
export function defaultValidateNameUniqueness<
  T extends BaseEnvironmentVariable,
>(
  allVariables: Array<{ name: string; formKey: string; envVar: T }>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const nameOccurrences = new Map<string, string[]>();

  allVariables.forEach(({ name, formKey }) => {
    const existing = nameOccurrences.get(name) || [];
    existing.push(formKey);
    nameOccurrences.set(name, existing);
  });

  nameOccurrences.forEach((formKeys) => {
    if (formKeys.length > 1) {
      formKeys.forEach((key) => {
        errors[`${key}.name`] = ERROR_ENV_VAR_NOT_UNIQUE;
      });
    }
  });

  return errors;
}

// Adapted from https://github.com/motdotla/dotenv/blob/cf4c56957974efb7238ecaba6f16e0afa895c194/lib/main.js#L12
const LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;
type ParsedEnvVar = {
  name: string;
  value: string;
  // Where the variable's match starts in the text.
  index: number;
  // Where its value, quotes included, starts and ends in the text. A quoted
  // value can span lines.
  valueStart: number;
  valueEnd: number;
};

// Each variable of .env text whose line breaks are "\n".
function _parseEnvVars(lines: string): Array<ParsedEnvVar> {
  const variables: Array<ParsedEnvVar> = [];

  let match = LINE.exec(lines);
  while (match !== null) {
    const key = match[1];
    // The value group starts right after the first "=" or ":", since neither
    // can appear in a key or before it.
    const valueStart = match.index + match[0].search(/[=:]/) + 1;
    const valueEnd = valueStart + (match[2]?.length ?? 0);

    // Default undefined or null to empty string
    let value = match[2] || "";

    // Remove whitespace
    value = value.trim();

    // Check if double quoted
    const maybeQuote = value[0];

    // Remove surrounding quotes
    value = value.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");

    // Expand newlines if double quoted
    if (maybeQuote === '"') {
      value = value.replace(/\\n/g, "\n");
      value = value.replace(/\\r/g, "\r");
    }

    variables.push({
      name: key,
      value,
      index: match.index,
      valueStart,
      valueEnd,
    });
    match = LINE.exec(lines);
  }

  return variables;
}

// A secret as "Copy All" and `npx convex env list` write it: a comment, so
// that the text is a valid .env file that holds no fake value.
const COMMENTED_SECRET =
  /^[ \t]*#[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*\[Secret omitted\][ \t]*$/gm;

/**
 * Parses pasted .env text. A secret exported without its value, as a comment,
 * becomes a secret with an empty value for the person to fill in.
 */
export function parseEnvVars(
  input: string,
): Array<BaseEnvironmentVariable> | null {
  const lines = input.replace(/\r\n?/gm, "\n");
  const parsed = _parseEnvVars(lines);
  // A line inside a quoted multiline value is part of that value, even when
  // it reads like a commented secret.
  const secrets = [...lines.matchAll(COMMENTED_SECRET)]
    .filter(
      (match) =>
        !parsed.some(
          ({ valueStart, valueEnd }) =>
            valueStart <= match.index && match.index < valueEnd,
        ),
    )
    .map((match) => ({
      name: match[1],
      value: "",
      secret: true,
      index: match.index,
    }));
  const variables = [
    ...parsed.map(({ name, value, index }) => ({ name, value, index })),
    ...secrets,
  ].sort((a, b) => a.index - b.index);
  if (variables.length === 0) {
    return null;
  }
  // A name set more than once keeps the place of its first line and the
  // value of its last, as in a .env file.
  const byName = new Map<string, BaseEnvironmentVariable>();
  for (const { index: _, ...variable } of variables) {
    byName.set(variable.name, variable);
  }
  return [...byName.values()];
}

function DisplayEnvVar<T extends BaseEnvironmentVariable>({
  environmentVariable,
  onEdit,
  onDelete,
  canEdit,
  canDelete,
  disabledTipForEdit,
  disabledTipForDelete,
  renderDisplayExtra,
  supportsSecrets,
}: {
  environmentVariable: T;
  onEdit: () => void;
  onDelete: () => void;
  canEdit: boolean;
  canDelete: boolean;
  disabledTipForEdit?: React.ReactNode;
  disabledTipForDelete?: React.ReactNode;
  renderDisplayExtra?: (props: { envVar: T }) => React.ReactNode;
  supportsSecrets: boolean;
}) {
  const formState = useFormikContext<FormState<T>>();
  const [showValue, setShowValue] = useState(false);
  const isSecret = environmentVariable.secret === true;

  return (
    <div className={rowClasses(supportsSecrets)}>
      <div className={ENVIRONMENT_VARIABLE_NAME_COLUMN}>
        <EnvironmentVariableName
          environmentVariable={environmentVariable}
          renderDisplayExtra={renderDisplayExtra}
        />
      </div>
      {isSecret && supportsSecrets ? (
        <SecretValueDisplay />
      ) : isSecret ? (
        <div className="flex min-h-(--env-var-contents-height) items-center gap-1.5 text-xs text-content-secondary">
          <LockClosedIcon className="size-3.5" />
          Secret
        </div>
      ) : environmentVariable.secret === false ? (
        <div className="flex min-h-(--env-var-contents-height) min-w-0 items-center font-mono">
          <pre className="min-w-0 text-xs break-all whitespace-pre-wrap text-content-primary">
            {environmentVariable.value}
          </pre>
        </div>
      ) : (
        <div className="flex min-h-(--env-var-contents-height) min-w-0 items-center gap-1 font-mono">
          <Button
            tip={showValue ? "Hide" : "Show"}
            aria-label={showValue ? "Hide" : "Show"}
            type="button"
            onClick={() => setShowValue(!showValue)}
            variant="neutral"
            inline
            size="sm"
            className="h-full"
            icon={showValue ? <EyeNoneIcon /> : <EyeOpenIcon />}
          />
          <div className="min-w-0 flex-1">
            {showValue ? (
              <pre className="animate-fadeInFromLoading cursor-not-allowed rounded-md border bg-background-primary p-1.5 px-2 break-all whitespace-pre-wrap text-content-primary">
                {environmentVariable.value}
              </pre>
            ) : (
              <span
                title="Hidden environment variable"
                className="block truncate text-xs text-content-primary"
              >
                •••••••••••••••
              </span>
            )}
          </div>
        </div>
      )}
      {supportsSecrets && (
        <EnvVarTypeDisplay secret={environmentVariable.secret} />
      )}
      <div className="flex h-(--env-var-contents-height) justify-between gap-2">
        <Button
          tip={
            !canEdit
              ? (disabledTipForEdit ??
                "You do not have permission to edit environment variables.")
              : "Edit"
          }
          aria-label="Edit"
          type="button"
          onClick={() => onEdit()}
          variant="neutral"
          icon={<Pencil2Icon />}
          disabled={formState.isSubmitting || !canEdit}
        />
        <Button
          tip={
            isSecret
              ? "The value of a secret can't be copied."
              : "Copy Name and Value"
          }
          aria-label="Copy Name and Value"
          type="button"
          onClick={async () => {
            const { formatted, warning } = formatEnvValueForDotfile(
              environmentVariable.value,
            );
            await copyTextToClipboard(
              `${environmentVariable.name}=${formatted}`,
            );
            if (warning) {
              toast(
                "warning",
                <div className="space-y-1">
                  <div>
                    Environment variable copied to the clipboard with the
                    following warning:
                  </div>
                  <div>
                    <code>{environmentVariable.name}</code>: {warning}
                  </div>
                </div>,
              );
            } else {
              toast(
                "success",
                "Environment variable name and value copied to the clipboard.",
              );
            }
          }}
          variant="neutral"
          icon={<ClipboardCopyIcon />}
          disabled={formState.isSubmitting || isSecret}
        />
        <Button
          tip={
            !canDelete
              ? (disabledTipForDelete ??
                "You do not have permission to delete environment variables.")
              : "Delete"
          }
          aria-label="Delete"
          type="button"
          onClick={() => onDelete()}
          variant="danger"
          icon={<MinusCircledIcon />}
          disabled={formState.isSubmitting || !canDelete}
        />
      </div>
    </div>
  );
}

function DeletedEnvVar<T extends BaseEnvironmentVariable>({
  environmentVariable,
  onCancelDelete,
  renderDisplayExtra,
  supportsSecrets,
}: {
  environmentVariable: T;
  onCancelDelete: () => void;
  renderDisplayExtra?: (props: { envVar: T }) => React.ReactNode;
  supportsSecrets: boolean;
}) {
  const formState = useFormikContext<FormState<T>>();

  return (
    <div className={rowClasses(supportsSecrets)}>
      <div
        className={`flex flex-col gap-1 ${ENVIRONMENT_VARIABLE_NAME_COLUMN}`}
      >
        <EnvironmentVariableName
          environmentVariable={environmentVariable}
          renderDisplayExtra={renderDisplayExtra}
        />
      </div>
      <div
        className={classNames(
          "flex h-(--env-var-contents-height) items-center justify-center gap-1 rounded-md border bg-background-error text-content-error",
          supportsSecrets && "col-span-2",
        )}
      >
        <MinusCircledIcon /> Will be deleted
      </div>
      <Button
        variant="neutral"
        className="min-h-(--env-var-contents-height) w-full justify-center"
        size="sm"
        onClick={() => onCancelDelete()}
        disabled={formState.isSubmitting}
        icon={<ResetIcon />}
      >
        Restore
      </Button>
    </div>
  );
}

function EnvironmentVariableName<T extends BaseEnvironmentVariable>({
  environmentVariable,
  renderDisplayExtra,
}: {
  environmentVariable: T;
  renderDisplayExtra?: (props: { envVar: T }) => React.ReactNode;
}) {
  return (
    <div className="flex min-h-(--env-var-contents-height) flex-col justify-center md:col-span-1">
      <div className="font-mono font-semibold break-all whitespace-pre-wrap text-content-primary">
        {environmentVariable.name}
      </div>
      {renderDisplayExtra?.({ envVar: environmentVariable })}
    </div>
  );
}

const EnvVarName = z
  .string()
  .min(1, "Environment variable name is required.")
  .max(256, "Environment variable name cannot exceed 256 characters.")
  .refine(
    (n) => /^[a-zA-Z_]+[a-zA-Z0-9_]*$/.test(n),
    "Name must start with a letter and only contain letters, numbers, and underscores.",
  );

const EnvVarValue = z
  .string()
  .max(8192, "Environment variable value cannot be larger than 8KB");

function EditEnvVarForm<T extends BaseEnvironmentVariable>({
  editIndex,
  onCancelEdit,
  renderEditExtra,
  supportsSecrets,
}: {
  editIndex: number;
  onCancelEdit: () => void;
  renderEditExtra?: (props: { formKey: string; envVar: T }) => React.ReactNode;
  supportsSecrets: boolean;
}) {
  const nameId = useId();
  const nameTipId = useId();
  const valueId = useId();

  const formState = useFormikContext<FormState<T>>();
  const { oldEnvVar, newEnvVar: envVar } =
    formState.values.editedVars[editIndex];
  const { value } = envVar;
  const formKey = `editedVars[${editIndex}].newEnvVar`;
  const wasSecret = oldEnvVar.secret === true;
  const { onValueSettled, onKindChosen } = useKindAutoPick(
    formKey,
    supportsSecrets,
  );

  return (
    <div className="animate-fadeInFromLoading">
      <div className={rowClasses(supportsSecrets)}>
        <label
          htmlFor={nameId}
          className={`flex flex-col gap-1 ${ENVIRONMENT_VARIABLE_NAME_COLUMN}`}
        >
          {wasSecret ? (
            // Renaming means setting the value under a new name, and the form
            // doesn't have a saved secret's value. Renaming a secret without
            // its value may come later, but needs an API change.
            // Read-only rather than disabled, so that keyboard and screen
            // reader users can reach the name and its explanation.
            <Tooltip tip={SECRET_NAME_FIXED_TIP} asChild>
              <div>
                <EnvVarNameInput
                  formKey={`${formKey}.name`}
                  id={nameId}
                  readOnly
                  aria-describedby={nameTipId}
                />
                <span id={nameTipId} className="sr-only">
                  {SECRET_NAME_FIXED_TIP}
                </span>
              </div>
            </Tooltip>
          ) : (
            <EnvVarNameInput formKey={`${formKey}.name`} id={nameId} />
          )}
        </label>
        <label
          htmlFor={valueId}
          className="flex min-w-0 grow flex-col flex-wrap gap-1"
        >
          <EnvVarValueInput
            formKey={`${formKey}.value`}
            id={valueId}
            placeholder={wasSecret ? "Enter a new value" : undefined}
            autoFocus={wasSecret}
            onSettled={onValueSettled}
            variableFormKey={supportsSecrets ? formKey : undefined}
          />
        </label>
        {supportsSecrets && (
          <EnvVarKindSwitch formKey={formKey} onChoose={onKindChosen} />
        )}
        <Button
          type="button"
          variant="neutral"
          className="h-fit min-h-(--env-var-contents-height) w-full justify-center"
          size="sm"
          onClick={() => onCancelEdit()}
          disabled={formState.isSubmitting}
          icon={<ResetIcon />}
        >
          Undo Edit
        </Button>
        {renderEditExtra && (
          <div className="col-span-full flex flex-col gap-1 py-1">
            {renderEditExtra?.({ formKey, envVar })}
          </div>
        )}
      </div>
      {value.length > 1 && value.startsWith('"') && value.endsWith('"') && (
        <Callout className="mb-2 w-full">
          Environment variables usually shouldn't be surrounded by quotes.
          Quotes are useful in shell syntax and .env files but shouldn't be
          included in the environment variable value.
        </Callout>
      )}
    </div>
  );
}

function EnvironmentVariableListItem<T extends BaseEnvironmentVariable>({
  environmentVariable,
  canEdit,
  canDelete,
  disabledTipForEdit,
  disabledTipForDelete,
  renderDisplayExtra,
  renderEditExtra,
  supportsSecrets,
}: {
  environmentVariable: T;
  canEdit: boolean;
  canDelete: boolean;
  disabledTipForEdit?: React.ReactNode;
  disabledTipForDelete?: React.ReactNode;
  renderDisplayExtra?: (props: { envVar: T }) => React.ReactNode;
  renderEditExtra?: (props: { formKey: string; envVar: T }) => React.ReactNode;
  supportsSecrets: boolean;
}) {
  const formState = useFormikContext<FormState<T>>();

  const editIndex = formState.values.editedVars.findIndex(
    (edit) => edit.oldEnvVar === environmentVariable,
  );
  const isEditing = editIndex !== -1;
  if (isEditing) {
    return (
      <EditEnvVarForm
        editIndex={editIndex}
        supportsSecrets={supportsSecrets}
        onCancelEdit={() => {
          const newEditedVars = [
            ...formState.values.editedVars.slice(0, editIndex),
            ...formState.values.editedVars.slice(editIndex + 1),
          ];
          void formState.setFieldValue("editedVars", newEditedVars);

          const { touched } = formState;
          setTimeout(() =>
            formState.setTouched(
              keepTouchedEdits(touched, (index) => index !== editIndex),
            ),
          );
        }}
        renderEditExtra={renderEditExtra}
      />
    );
  }

  const deleteIndex = formState.values.deletedVars.findIndex(
    (deletedVar) => deletedVar === environmentVariable,
  );
  const isDeleting = deleteIndex !== -1;
  if (isDeleting) {
    return (
      <DeletedEnvVar
        environmentVariable={environmentVariable}
        onCancelDelete={() => {
          const newDeletedVars = [
            ...formState.values.deletedVars.slice(0, deleteIndex),
            ...formState.values.deletedVars.slice(deleteIndex + 1),
          ];
          void formState.setFieldValue("deletedVars", newDeletedVars);
        }}
        renderDisplayExtra={renderDisplayExtra}
        supportsSecrets={supportsSecrets}
      />
    );
  }

  return (
    <DisplayEnvVar
      supportsSecrets={supportsSecrets}
      canEdit={canEdit}
      canDelete={canDelete}
      disabledTipForEdit={disabledTipForEdit}
      disabledTipForDelete={disabledTipForDelete}
      environmentVariable={environmentVariable}
      onEdit={() => {
        void formState.setFieldValue("editedVars", [
          ...formState.values.editedVars,
          {
            oldEnvVar: environmentVariable,
            newEnvVar: environmentVariable.secret
              ? { ...cloneDeep(environmentVariable), value: "" }
              : withDetectedKind(
                  cloneDeep(environmentVariable),
                  supportsSecrets,
                ),
          },
        ]);
      }}
      onDelete={() => {
        void formState.setFieldValue("deletedVars", [
          ...formState.values.deletedVars,
          environmentVariable,
        ]);
      }}
      renderDisplayExtra={renderDisplayExtra}
    />
  );
}

// A counter rather than crypto.randomUUID(), which exists only in secure
// contexts, and a self-hosted dashboard can be served over plain HTTP.
let lastNewVarRowId = 0;
function nextNewVarRowId() {
  lastNewVarRowId += 1;
  return lastNewVarRowId;
}

function NewEnvVars<T extends BaseEnvironmentVariable>({
  existingEnvVars,
  canCreate,
  disabledTipForCreate,
  renderEditExtra,
  renderSaveButton,
  initEnvVar,
  supportsSecrets,
}: {
  existingEnvVars: Array<T>;
  renderSaveButton?: RenderSaveButton;
  canCreate: boolean;
  disabledTipForCreate?: React.ReactNode;
  renderEditExtra?: (props: { formKey: string; envVar: T }) => React.ReactNode;
  initEnvVar: (envVar: { name: string; value: string }) => T;
  supportsSecrets: boolean;
}) {
  const formState = useFormikContext<FormState<T>>();

  const hasPendingChanges =
    formState.values.editedVars.length > 0 ||
    formState.values.newVars.length > 0 ||
    formState.values.deletedVars.length > 0;

  // React keys for the rows of `newVars`, kept in step with it by the
  // handlers below. Keying by index would give a row's component state, such
  // as whether its kind was chosen with the switch, to the row that takes its
  // place when one is removed.
  const rowIds = useRef<number[]>([]);
  if (rowIds.current.length !== formState.values.newVars.length) {
    // The list was replaced from outside: initial values, or the reset after
    // saving.
    rowIds.current = formState.values.newVars.map(nextNewVarRowId);
  }

  const handlePaste = (
    index: number,
    envVars: Array<BaseEnvironmentVariable>,
  ) => {
    const pastedVars = envVars.map(({ name, value, secret }) =>
      secret && supportsSecrets
        ? { ...initEnvVar({ name, value }), secret }
        : withDetectedKind(initEnvVar({ name, value }), supportsSecrets),
    );
    const { newVars } = formState.values;
    const previousTouched = formState.touched.newVars;
    const newVarsTouched = newVars.map((_, rowIndex) =>
      Array.isArray(previousTouched) ? previousTouched[rowIndex] : undefined,
    );
    // Pasted variables go at the end so a paste never overwrites what was
    // typed. The row pasted into is dropped only when it is blank, which is
    // the usual case after clicking Add.
    const target = newVars[index];
    const keepTarget = target.name !== "" || target.value !== "";
    const keptIndices = newVars
      .map((_, rowIndex) => rowIndex)
      .filter((rowIndex) => rowIndex !== index || keepTarget);

    rowIds.current = [
      ...keptIndices.map((rowIndex) => rowIds.current[rowIndex]),
      ...pastedVars.map(nextNewVarRowId),
    ];
    void formState.setFieldValue("newVars", [
      ...keptIndices.map((rowIndex) => newVars[rowIndex]),
      ...pastedVars,
    ]);
    void formState.setTouched(
      setIn(formState.touched, "newVars", [
        ...keptIndices.map((rowIndex) => newVarsTouched[rowIndex]),
        ...pastedVars.map(() => ({ name: true, value: true })),
      ]),
      false,
    );
  };

  return (
    <div>
      {formState.values.newVars.length > 0 && (
        <>
          <div className="divide-y divide-border-transparent border-t">
            {formState.values.newVars.map((envVar, index) => (
              <NewEnvVar
                key={rowIds.current[index]}
                newVarIndex={index}
                envVar={envVar}
                supportsSecrets={supportsSecrets}
                onDelete={() => {
                  const newVars = [
                    ...formState.values.newVars.slice(0, index),
                    ...formState.values.newVars.slice(index + 1),
                  ];
                  rowIds.current = rowIds.current.filter(
                    (_, rowIndex) => rowIndex !== index,
                  );
                  void formState.setFieldValue("newVars", newVars);

                  // https://github.com/jaredpalmer/formik/issues/2059#issuecomment-612733378
                  setTimeout(() => {
                    void formState.setTouched({
                      newVars: newVars.map(() => ({ name: true, value: true })),
                    } as any);
                  });
                }}
                onPasteVariables={(input) => handlePaste(index, input)}
                isLastVariable={index === formState.values.newVars.length - 1}
                renderEditExtra={renderEditExtra}
              />
            ))}
          </div>

          <p className="pt-2 pb-4 text-content-secondary">
            Tip: Paste your .env file directly into here!
          </p>
        </>
      )}

      <div className="my-2 flex place-content-between">
        <div className="flex gap-2">
          <Button
            type="button"
            variant="neutral"
            onClick={() => {
              rowIds.current = [...rowIds.current, nextNewVarRowId()];
              void formState.setFieldValue("newVars", [
                ...formState.values.newVars,
                initEnvVar({ name: "", value: "" }),
              ]);
            }}
            icon={<PlusCircledIcon />}
            disabled={formState.isSubmitting || !canCreate}
            tip={
              !canCreate
                ? (disabledTipForCreate ??
                  "You do not have permission to add new environment variables.")
                : undefined
            }
          >
            Add
          </Button>

          {existingEnvVars.length > 0 && (
            <Button
              type="button"
              variant="neutral"
              onClick={async () => {
                const formattedEnvVars = existingEnvVars.map(
                  ({ name, value, secret }) => {
                    if (secret) {
                      // A comment, so that the copied text is a valid .env
                      // file that holds no fake value.
                      return {
                        name,
                        line: `# ${name}=${SECRET_ENV_VAR_PLACEHOLDER}`,
                        warning: undefined,
                      };
                    }
                    const { formatted, warning } =
                      formatEnvValueForDotfile(value);
                    return { name, line: `${name}=${formatted}`, warning };
                  },
                );
                await copyTextToClipboard(
                  formattedEnvVars.map(({ line }) => line).join("\n"),
                );

                const warnings = formattedEnvVars.flatMap(
                  ({ name, warning }) => (warning ? [{ name, warning }] : []),
                );
                if (warnings.length > 0) {
                  toast(
                    "warning",
                    <div className="space-y-1">
                      <div>
                        Environment variables copied to the clipboard with the
                        following warnings:
                      </div>
                      <ul className="list-disc pl-4">
                        {warnings.map(({ name, warning }, index) => (
                          <li key={index}>
                            <code>{name}</code>: {warning}
                          </li>
                        ))}
                      </ul>
                    </div>,
                  );
                } else {
                  toast(
                    "success",
                    "Environment variables copied to the clipboard.",
                  );
                }
              }}
              icon={<ClipboardCopyIcon />}
            >
              Copy All
            </Button>
          )}
        </div>

        {hasPendingChanges && (
          <div className="flex flex-wrap items-center gap-3">
            {renderSaveButton?.({
              isSubmitting: formState.isSubmitting,
              isValid: formState.isValid,
              submitForm: formState.submitForm,
            }) ?? (
              // Clickable while invalid: submitting touches every field, which
              // reveals the errors of fields the user hasn't left yet.
              <Button type="submit" disabled={formState.isSubmitting}>
                {formState.values.editedVars.length +
                  formState.values.newVars.length +
                  formState.values.deletedVars.length >=
                2
                  ? "Save All"
                  : "Save"}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function NewEnvVar<T extends BaseEnvironmentVariable>({
  newVarIndex,
  envVar,
  onDelete,
  onPasteVariables,
  isLastVariable,
  renderEditExtra,
  supportsSecrets,
}: {
  newVarIndex: number;
  envVar: T;
  onDelete: () => void;
  onPasteVariables: (variables: Array<BaseEnvironmentVariable>) => void;
  isLastVariable: boolean;
  renderEditExtra?: (props: { formKey: string; envVar: T }) => React.ReactNode;
  supportsSecrets: boolean;
}) {
  const nameId = useId();
  const valueId = useId();
  const { value } = envVar;
  const formKey = `newVars[${newVarIndex}]`;
  const { onValueSettled, onKindChosen } = useKindAutoPick(
    formKey,
    supportsSecrets,
  );

  return (
    <div className={rowClasses(supportsSecrets)}>
      <label
        htmlFor={nameId}
        className={`flex flex-col gap-1 ${ENVIRONMENT_VARIABLE_NAME_COLUMN}`}
      >
        <div>
          <EnvVarNameInput
            formKey={`${formKey}.name`}
            id={nameId}
            onPaste={(e) => {
              const variables = parseEnvVars(e.clipboardData.getData("text"));
              if (variables) {
                e.preventDefault();
                onPasteVariables(variables);
              }
            }}
            autoFocus={isLastVariable}
          />
        </div>
      </label>

      <label htmlFor={valueId} className="flex min-w-0 flex-col gap-1">
        <div>
          <EnvVarValueInput
            formKey={`${formKey}.value`}
            id={valueId}
            onSettled={onValueSettled}
            variableFormKey={supportsSecrets ? formKey : undefined}
          />
          {value.length > 1 && value.startsWith('"') && value.endsWith('"') && (
            <Callout>
              Environment variables usually shouldn't be surrounded by quotes.
              Quotes are useful in shell syntax and .env files but shouldn't be
              included in the environment variable value.
            </Callout>
          )}
        </div>
      </label>
      {supportsSecrets && (
        <EnvVarKindSwitch formKey={formKey} onChoose={onKindChosen} />
      )}

      <Button
        tip="Remove"
        aria-label="Remove"
        type="button"
        onClick={() => {
          onDelete();
        }}
        className="min-h-(--env-var-contents-height) w-fit self-start"
        variant="neutral"
        size="sm"
        icon={<MinusCircledIcon />}
      />

      {renderEditExtra && (
        <div className="col-span-full flex flex-col gap-1 py-1 md:col-start-1 md:row-start-2">
          {renderEditExtra?.({ formKey, envVar })}
        </div>
      )}
    </div>
  );
}

function EnvVarNameInput({
  formKey,
  id,
  onPaste,
  autoFocus = false,
  readOnly = false,
  "aria-describedby": ariaDescribedBy,
}: {
  formKey: string;
  id: string;
  onPaste?: ClipboardEventHandler;
  autoFocus?: boolean;
  readOnly?: boolean;
  "aria-describedby"?: string;
}) {
  const formState = useFormikContext();
  const error = (formState.errors as Record<string, string>)[formKey];
  const touched = getIn(formState.touched, formKey);

  return (
    <TextInput
      id={id}
      className={cn(
        "font-mono",
        readOnly &&
          "cursor-not-allowed bg-background-tertiary text-content-secondary",
      )}
      label="Name"
      labelHidden
      disabled={formState.isSubmitting}
      readOnly={readOnly}
      aria-describedby={ariaDescribedBy}
      {...formState.getFieldProps(formKey)}
      onPaste={onPaste}
      error={
        (touched || error === ERROR_ENV_VAR_NOT_UNIQUE) && error
          ? error
          : undefined
      }
      autoFocus={autoFocus}
    />
  );
}

type EnvVarKind = "config" | "secret";

// Both are readable by functions; the difference is whether the dashboard and
// the CLI show the value. Neither is ever sent to your app's users.
const CONFIG_TIP = (
  <>
    <strong className="font-semibold">Config</strong>: can be viewed in the
    dashboard and CLI.
  </>
);
const SECRET_TIP = (
  <>
    <strong className="font-semibold">Secret</strong>: can’t be viewed in the
    dashboard or CLI once saved. Only the code in your functions can read it.
  </>
);
const UNSET_TYPE_TIP =
  "This variable was saved before you could choose Config or Secret. Its value is masked until you reveal it.";

function EnvVarTypeHeader() {
  return (
    <div className="flex items-center gap-1">
      <span className="text-sm text-content-secondary">Type</span>
      <Tooltip
        side="top"
        aria-label="About types"
        className={TOOLTIP_TRIGGER_FOCUS_CLASSES}
        tip={
          <div className="flex max-w-64 flex-col gap-2 text-left">
            <div className="flex gap-1.5">
              <GearIcon className="mt-0.5 size-3.5 shrink-0 text-content-secondary" />
              <span>{CONFIG_TIP}</span>
            </div>
            <div className="flex gap-1.5">
              <LockClosedIcon className="mt-0.5 size-3.5 shrink-0 text-content-secondary" />
              <span>{SECRET_TIP}</span>
            </div>
          </div>
        }
      >
        <InfoCircledIcon className="size-3.5 text-content-secondary" />
      </Tooltip>
    </div>
  );
}

// Tooltip triggers drop the browser's outline, so they need a ring of their
// own to show keyboard focus.
const TOOLTIP_TRIGGER_FOCUS_CLASSES =
  "flex items-center rounded-sm focus-visible:ring-2 focus-visible:ring-border-selected";

const SECRET_VALUE_TIP = "The value of a secret can’t be viewed.";

// Like a masked config value, without the button to reveal it.
function SecretValueDisplay() {
  return (
    <div className="flex min-h-(--env-var-contents-height) items-center">
      <Tooltip
        tip={SECRET_VALUE_TIP}
        aria-label="Value hidden"
        className={TOOLTIP_TRIGGER_FOCUS_CLASSES}
      >
        <span
          aria-hidden
          className="font-mono text-xs text-content-tertiary select-none"
        >
          •••••••••••••••
        </span>
      </Tooltip>
    </div>
  );
}

function EnvVarTypeDisplay({ secret }: { secret: boolean | undefined }) {
  if (secret === undefined) {
    // Saved before types existed.
    return (
      <div className="flex h-(--env-var-contents-height) items-center text-xs text-content-secondary">
        <Tooltip
          tip={UNSET_TYPE_TIP}
          aria-label="No type"
          className={TOOLTIP_TRIGGER_FOCUS_CLASSES}
        >
          <span aria-hidden>—</span>
        </Tooltip>
      </div>
    );
  }
  const Icon = secret ? LockClosedIcon : GearIcon;
  return (
    <div className="flex h-(--env-var-contents-height) items-center gap-1.5 text-xs text-content-secondary">
      <Icon className="size-3.5 shrink-0" />
      {secret ? "Secret" : "Config"}
    </div>
  );
}

// The `secret` field for a variable whose value is clearly one kind:
// undefined, which is undecided, when it is neither.
function detectedSecretField(envVar: BaseEnvironmentVariable) {
  const kind = detectKind(envVar);
  return kind === "unknown" ? undefined : kind === "secret";
}

// A variable whose kind is undecided takes the kind its value clearly has.
function withDetectedKind<T extends BaseEnvironmentVariable>(
  envVar: T,
  supportsSecrets: boolean,
): T {
  if (!supportsSecrets || envVar.secret !== undefined) {
    return envVar;
  }
  const secret = detectedSecretField(envVar);
  return secret === undefined ? envVar : { ...envVar, secret };
}

// Picks the kind of the variable at `formKey` when the value typed or pasted
// into it is clearly secret or clearly config. A kind chosen with the switch,
// or already saved, is left alone.
function useKindAutoPick(formKey: string, supportsSecrets: boolean) {
  const formState = useFormikContext();
  const chosenWithSwitch = useRef(false);
  const autoPicked = useRef(false);
  const secret = getIn(formState.values, `${formKey}.secret`) as
    | boolean
    | undefined;

  return {
    onValueSettled: (value: string) => {
      if (!supportsSecrets || chosenWithSwitch.current) {
        return;
      }
      if (secret !== undefined && !autoPicked.current) {
        return;
      }
      const name = getIn(formState.values, `${formKey}.name`) as string;
      const detected = detectedSecretField({ name, value });
      autoPicked.current = detected !== undefined;
      void formState.setFieldValue(`${formKey}.secret`, detected);
    },
    onKindChosen: () => {
      chosenWithSwitch.current = true;
    },
  };
}

// Sets `secret` on the variable at `formKey`. Nothing is selected while it
// is undefined, and saving then reports ERROR_KIND_UNDECIDED on the switch
// through the browser's form validation.
function EnvVarKindSwitch({
  formKey,
  onChoose,
}: {
  formKey: string;
  onChoose: () => void;
}) {
  const formState = useFormikContext();
  const secret = getIn(formState.values, `${formKey}.secret`) as
    | boolean
    | undefined;
  const validityInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    validityInput.current?.setCustomValidity(
      secret === undefined ? ERROR_KIND_UNDECIDED : "",
    );
  }, [secret]);
  return (
    <div className="flex h-(--env-var-contents-height) shrink-0 items-center">
      {/* The switch is made of buttons, which take no part in form
          validation. This input covers exactly the switch, so that the
          browser points its validation message at the switch's center. */}
      <div className="relative">
        <input
          ref={validityInput}
          className="pointer-events-none absolute inset-0 opacity-0"
          tabIndex={-1}
          aria-hidden
          value=""
          onChange={() => {}}
        />
        <SegmentedControl<EnvVarKind>
          size="sm"
          // Matches the height of the name and value inputs beside it.
          className="h-full"
          value={secret === undefined ? null : secret ? "secret" : "config"}
          onChange={(kind) => {
            onChoose();
            void formState.setFieldValue(
              `${formKey}.secret`,
              kind === "secret",
            );
          }}
          options={[
            {
              value: "config",
              label: <GearIcon aria-label="Config" className="size-3.5" />,
              tip: CONFIG_TIP,
            },
            {
              value: "secret",
              label: (
                <LockClosedIcon aria-label="Secret" className="size-3.5" />
              ),
              tip: SECRET_TIP,
            },
          ]}
        />
      </div>
    </div>
  );
}

function EnvVarValueInput({
  formKey,
  id,
  autoFocus = false,
  placeholder,
  onSettled,
  variableFormKey,
}: {
  formKey: string;
  id: string;
  autoFocus?: boolean;
  placeholder?: string;
  /** Called with the value once it is pasted or the field loses focus. */
  onSettled?: (value: string) => void;
  /**
   * The form key of the variable this value belongs to, when it can be a
   * secret. The input then warns while the variable is set to Config and
   * its value looks like a credential.
   */
  variableFormKey?: string;
}) {
  const formState = useFormikContext();
  const error = (formState.errors as Record<string, string>)[formKey];
  const value = getIn(formState.values, formKey) as string;
  const touched = Boolean(getIn(formState.touched, formKey));

  const hasAnyWhitespace = /\s/.test(value);
  const hasLeadingOrTrailingWhitespace =
    value.length > 0 && value !== value.trim();
  const hasReturnCharacter = value.includes("\n");
  const emptyStringWarning =
    touched && value === "" ? "This value is an empty string." : "";
  // Pasting `NAME=[Secret omitted]` (the uncommented form) keeps the text as
  // the value: unlike the CLI's `env set --from-file`, which skips it, the
  // form can say what saving it does.
  const secretPlaceholderWarning =
    value === SECRET_ENV_VAR_PLACEHOLDER
      ? `This is the placeholder Convex shows in place of a secret’s value, not the secret itself. Saving sets the value to the literal text “${SECRET_ENV_VAR_PLACEHOLDER}”.`
      : "";

  // Follows the variable's state rather than the moment Config is chosen, so
  // that it shows whatever the order: Config chosen before the value is
  // pasted, a saved Config variable given a new value, or a pasted .env file.
  // The warning goes one way because the two mistakes cost differently: a
  // credential set to Config is visible to everyone with access to the
  // deployment, while config set to Secret only can't be read back, which
  // someone may want for an internal URL or a numeric code.
  const credentialWarning =
    variableFormKey !== undefined &&
    getIn(formState.values, `${variableFormKey}.secret`) === false &&
    detectKind({
      name: getIn(formState.values, `${variableFormKey}.name`) as string,
      value,
    }) === "secret"
      ? WARNING_CONFIG_LOOKS_LIKE_SECRET
      : "";

  // Build whitespace warning message
  let whitespaceWarning = "";
  if (hasLeadingOrTrailingWhitespace || hasReturnCharacter) {
    const hasLeading = value !== value.trimStart();
    const hasTrailing = value !== value.trimEnd();
    if (hasLeading && hasTrailing) {
      whitespaceWarning = "This value has leading and trailing whitespace.";
    } else if (hasLeading) {
      whitespaceWarning = "This value has leading whitespace.";
    } else if (hasTrailing) {
      whitespaceWarning = "This value has trailing whitespace.";
    } else {
      whitespaceWarning = "This value contains return characters.";
    }
  }

  // Build whitespace indicator overlay parts - one element per character
  const whitespaceOverlayParts: { text: string; className: string }[] = [];
  if (hasAnyWhitespace) {
    const trimmedStart = value.trimStart();
    const trimmedEnd = value.trimEnd();
    const leadingCount = value.length - trimmedStart.length;
    const trailingCount = value.length - trimmedEnd.length;

    for (let i = 0; i < value.length; i++) {
      const char = value[i];
      const isSpace = char === " ";
      const isLineReturn = char === "\n";
      const isLeading = i < leadingCount;
      const isTrailing = i >= value.length - trailingCount;
      const colorClass =
        (isSpace && (isLeading || isTrailing)) || isLineReturn
          ? "text-content-warning bg-background-warning/60"
          : isSpace
            ? "text-content-tertiary/50"
            : "text-transparent";
      const displayChar = isSpace ? "␣" : isLineReturn ? "↵\n" : char;

      whitespaceOverlayParts.push({ text: displayChar, className: colorClass });
    }
  }

  const { hint, hintStyle } =
    touched && error
      ? {
          hint: error,
          hintStyle: "error" as const,
        }
      : secretPlaceholderWarning
        ? {
            hint: secretPlaceholderWarning,
            hintStyle: "warning" as const,
          }
        : credentialWarning
          ? {
              hint: credentialWarning,
              hintStyle: "warning" as const,
            }
          : emptyStringWarning
            ? {
                hint: emptyStringWarning,
                hintStyle: "warning" as const,
              }
            : whitespaceWarning
              ? {
                  hint: whitespaceWarning,
                  hintStyle: "warning" as const,
                }
              : { hint: null, hintStyle: null };

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-resize textarea based on content
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  }, [value]);

  return (
    <>
      <div className="relative overflow-hidden">
        <textarea
          ref={textareaRef}
          id={id}
          aria-label="Value"
          className={cn(
            "block min-h-(--env-var-contents-height) w-full",
            "resize-none",
            "overflow-hidden rounded-md border bg-background-secondary",
            "px-2 py-1.5",
            "font-mono text-sm break-all whitespace-break-spaces placeholder-content-tertiary",
            "focus:outline-hidden",
            "disabled:cursor-not-allowed disabled:bg-background-tertiary disabled:text-content-secondary",
            hintStyle === "error"
              ? "focus:border-content-error"
              : hintStyle === "warning"
                ? "focus:border-content-warning"
                : "text-content-primary focus:border-border-selected",
          )}
          disabled={formState.isSubmitting}
          {...formState.getFieldProps(formKey)}
          onBlur={(e) => {
            formState.handleBlur(e);
            onSettled?.(e.currentTarget.value);
          }}
          onPaste={(e) => {
            // The pasted text reaches the textarea after this event.
            const textarea = e.currentTarget;
            setTimeout(() => onSettled?.(textarea.value));
          }}
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          placeholder={placeholder}
          rows={1}
        />
        {hasAnyWhitespace && (
          <pre
            className="pointer-events-none absolute inset-0 mt-0.5 ml-px max-h-full max-w-full animate-fadeInFromLoading overflow-hidden rounded-md p-1.5 px-2 font-mono break-all whitespace-pre-wrap"
            aria-hidden="true"
          >
            {whitespaceOverlayParts.map((part, i) => (
              <span key={i} className={part.className}>
                {part.text}
              </span>
            ))}
          </pre>
        )}
      </div>
      {hint && (
        <p
          className={cn(
            "mt-1 flex max-w-full animate-fadeInFromLoading gap-1 text-xs wrap-break-word",
            hintStyle === "error"
              ? "text-content-errorSecondary"
              : "text-content-warning",
          )}
          role="alert"
        >
          {hint}
        </p>
      )}
    </>
  );
}
