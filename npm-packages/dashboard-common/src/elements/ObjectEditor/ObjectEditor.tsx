import { Value } from "convex/values";
import { lazy, Suspense, useCallback, useRef } from "react";

import { cn } from "@ui/cn";
import { useIsMobileDevice } from "@ui/useIsMobileDevice";
import { WalkAstOptions } from "./ast/walkAst";
import { PlainObjectEditor } from "./PlainObjectEditor";
const CodeObjectEditor = lazy(() =>
  import("./CodeObjectEditor").then((module) => ({
    default: module.CodeObjectEditor,
  })),
);

export type ObjectEditorProps = {
  defaultValue?: Value;
  // Seeds the editor with this text instead of the stringified `defaultValue`,
  // for text that has no value to stringify (something that doesn't parse).
  defaultInnerText?: string;
  onChange(v?: Value): void;
  onChangeInnerText?(v: string): void;
  // `shown` is false while `deferErrorsUntilEdit` is holding these errors back:
  // they are real (the value can't be used) but not the user's to see yet.
  onError(errors: string[], shown: boolean): void;
  path: string;
  className?: string;
  // Classes to apply to the editor.
  editorClassname?: string;
  // Classes to apply if the ObjectEditor has more than one line of code.
  multilineClasses?: string;
  fullHeight?: boolean;
  autoFocus?: boolean;
  saveAction?(): void;
  // If true, the save action will be triggered by pressing Enter in addition to Ctrl/Cmd+Enter.
  enterSaves?: boolean;
  // If enabled, the find (Cmd/Ctrl+F) action will be disabled.
  disableFind?: boolean;
  padding?: boolean;
  showLineNumbers?: boolean;
  disableFolding?: boolean;
  // Leaves the value the editor is seeded with unmarked until the first edit,
  // so an editor that opens on a value that doesn't validate doesn't open on an
  // error the user hasn't caused.
  deferErrorsUntilEdit?: boolean;
  // If true, calls to onError will include errors produced by the validated.
  // In either case, the editor will still show the errors.
  shouldSurfaceValidatorErrors?: boolean;
  // Whether to show the full table name in the decoration for ID references.
  showTableNames?: boolean;
  size?: "sm" | "md";
  disabled?: boolean;
  // Renders tooltips in `document.body` so they escape the dialogs and panels
  // the editor sits in. Defaults to true.
  tooltipsInBody?: boolean;
  placeholder?: string;
  "aria-label"?: string;
} & WalkAstOptions;

export function ObjectEditor(props: ObjectEditorProps) {
  const isMobile = useIsMobileDevice();
  const valueRef = useRef(props.defaultValue);
  const onChangeRef = useRef(props.onChange);
  onChangeRef.current = props.onChange;
  const handleChange = useCallback((v?: Value) => {
    valueRef.current = v;
    onChangeRef.current(v);
  }, []);

  if (isMobile) {
    return (
      <PlainObjectEditor
        defaultValue={valueRef.current}
        onChange={handleChange}
        onError={props.onError}
        onChangeInnerText={props.onChangeInnerText}
        defaultInnerText={props.defaultInnerText}
        deferErrorsUntilEdit={props.deferErrorsUntilEdit}
        mode={props.mode}
        validator={props.validator}
        allowTopLevelUndefined={
          "allowTopLevelUndefined" in props
            ? !!props.allowTopLevelUndefined
            : undefined
        }
        shouldSurfaceValidatorErrors={props.shouldSurfaceValidatorErrors}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        fullHeight={props.fullHeight}
        saveAction={props.saveAction}
        enterSaves={props.enterSaves}
        placeholder={props.placeholder}
        className={cn(props.className, props.editorClassname)}
        aria-label={props["aria-label"]}
      />
    );
  }

  return (
    <Suspense fallback={null}>
      <CodeObjectEditor
        // The editor is seeded once, so a new `path` starts a new editor.
        key={props.path}
        {...props}
        defaultValue={valueRef.current}
        onChange={handleChange}
      />
    </Suspense>
  );
}
