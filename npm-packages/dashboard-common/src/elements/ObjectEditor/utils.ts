import { ValidatorJSON, Value } from "convex/values";
import isEqual from "lodash/isEqual";
import isArray from "lodash/isArray";
import isPlainObject from "lodash/isPlainObject";
import { UNDEFINED_PLACEHOLDER } from "system-udfs/convex/_system/frontend/lib/values";
import { stringifyValue } from "@common/lib/stringifyValue";
import {
  ConvexSchemaValidationError,
  ConvexValidationError,
  LiteralNode,
} from "./ast/types";
import { walkAst } from "./ast/walkAst";

export type ObjectEditorMode =
  | "editField"
  | "addDocuments"
  | "editDocument"
  | "patchDocuments";

// Special case -- empty documents should be formatted to include space to entry a new field right away.
const emptyObject = "{\n\n}";

export function initialEditorText(
  defaultValue: Value | undefined,
  defaultInnerText: string | undefined,
  mode: ObjectEditorMode,
) {
  if (defaultInnerText !== undefined) {
    return defaultInnerText;
  }
  if (defaultValue === undefined) {
    return "";
  }
  if (isEqual(defaultValue, {})) {
    return emptyObject;
  }
  if (isEqual(defaultValue, [{}])) {
    return `[${emptyObject}]`;
  }
  const indentTopLevel = mode === "addDocuments" || mode === "editDocument";
  return stringifyValue(defaultValue, true, indentTopLevel);
}

export const numLinesFromCode = (code: string) => code.split("\n").length + 1;

// Where to put the cursor when an editor autofocuses on `code`, as a 1-based
// line and column: inside the closing brace, bracket, or quote of the value, or
// after it for values that aren't wrapped in anything.
export function initialCursorPosition(
  code: string,
  defaultValue: Value | undefined,
): { lineNumber: number; column: number } | undefined {
  if (!code) {
    return undefined;
  }
  const codeLines = code.trimEnd().split("\n");
  let lastLine = codeLines.pop();

  let isMultiLineObject = false;
  if (lastLine === "}") {
    lastLine = codeLines.pop();
    isMultiLineObject = true;
  }
  if (lastLine === undefined) {
    return undefined;
  }

  const column =
    isPlainObject(defaultValue) ||
    isArray(defaultValue) ||
    (typeof defaultValue === "string" && !isMultiLineObject)
      ? lastLine.length
      : lastLine.length + 1;
  return {
    // Objects rendered on multiple lines should have the last line be set to the line before the closing brace.
    lineNumber: code.split("\n").length - (isMultiLineObject ? 1 : 0),
    column,
  };
}

// The messages of `errors` that make the value unusable. Schema validation
// errors only count when `shouldSurfaceValidatorErrors` is set; otherwise
// they are shown in the editor as warnings.
export function surfacedErrorMessages(
  errors: ConvexValidationError[],
  shouldSurfaceValidatorErrors: boolean,
) {
  return errors
    .filter(
      (e) =>
        shouldSurfaceValidatorErrors ||
        !(e instanceof ConvexSchemaValidationError),
    )
    .map((e) => e.message);
}

export function isWarning(
  error: ConvexValidationError,
  shouldSurfaceValidatorErrors: boolean,
) {
  return (
    !shouldSurfaceValidatorErrors &&
    error instanceof ConvexSchemaValidationError
  );
}

export function handleCodeChange(
  code: string | undefined,
  mode: ObjectEditorMode,
  validator: ValidatorJSON | undefined,
  allowTopLevelUndefined: boolean,
  shouldSurfaceValidatorErrors: boolean,
  handleError: (errors: ConvexValidationError[]) => boolean,
  onChange: (result: Value) => void,
  getDocumentRefs: (ids: LiteralNode[]) => void,
) {
  try {
    const {
      value: result,
      errors: astErrors,
      ids: newIds,
    } = processCode(
      code,
      mode,
      validator,
      allowTopLevelUndefined,
      shouldSurfaceValidatorErrors,
    );
    const hasSurfacedErrors = handleError(astErrors);
    if (!hasSurfacedErrors) {
      onChange(result);
    }
    getDocumentRefs(newIds);
  } catch (e: any) {
    if (e instanceof SyntaxError) {
      const result = e.message.match(/(.*) \(([0-9]+):([0-9]+)\)/);
      if (result) {
        const message = result[1];
        const line = parseInt(result[2]);
        const column = parseInt(result[3]) + 1;
        const position = { line, column, offset: 0 };
        handleError([
          new ConvexValidationError(message, {
            start: position,
            end: position,
          }),
        ]);
        return;
      }
    }
    throw e;
  }
}

export function processCode(
  code: string | undefined,
  mode: ObjectEditorMode,
  validator: ValidatorJSON | undefined,
  allowTopLevelUndefined: boolean,
  shouldSurfaceValidatorErrors: boolean,
) {
  return code
    ? walkAst(
        code,
        mode === "editField"
          ? {
              validator,
              mode,
              allowTopLevelUndefined,
            }
          : {
              validator,
              mode,
            },
      )
    : {
        value: UNDEFINED_PLACEHOLDER,
        errors:
          // Edge case: Here, we have to handle the case where the top level is not a document, like in CellEditor.
          // In this case, we do not want to allow the user to enter undefined if their field is not optional.
          mode === "editField" &&
          !allowTopLevelUndefined &&
          validator &&
          shouldSurfaceValidatorErrors
            ? [
                new ConvexSchemaValidationError(
                  "RequiredPropertyMissing",
                  validator,
                  undefined,
                ),
              ]
            : [],
        ids: [],
      };
}

export function moveFocus(forward = true) {
  const focusableElements = Array.from(
    document.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
    // @ts-expect-error -- we assume `.disabled` and `.offsetParent` to be present on all elements
  ).filter((el) => !el.disabled && el.offsetParent !== null);

  const currentIndex = document.activeElement
    ? focusableElements.indexOf(document.activeElement)
    : -1;
  if (currentIndex === -1) {
    return;
  }
  let nextIndex = forward ? currentIndex + 1 : currentIndex - 1;

  if (nextIndex >= focusableElements.length) nextIndex = 0; // Loop to first
  if (nextIndex < 0) nextIndex = focusableElements.length - 1; // Loop to last

  const nextElement = focusableElements[nextIndex];
  if (nextElement && nextElement instanceof HTMLElement) {
    nextElement.focus();
  }
}
