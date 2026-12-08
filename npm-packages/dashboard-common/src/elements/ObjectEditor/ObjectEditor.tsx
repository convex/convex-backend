import Editor, {
  BeforeMount,
  DiffEditorProps,
  EditorProps,
} from "@monaco-editor/react";
import { Value } from "convex/values";
import React, {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import { cn } from "@ui/cn";
import { useIsMobileDevice } from "@ui/useIsMobileDevice";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";
import { useCodeMirrorEnabled } from "@common/elements/CodeMirror/flag";
import { ConvexValidationError } from "./ast/types";
import { WalkAstOptions } from "./ast/walkAst";
import { registerIdCommands, useIdDecorations } from "./useIdDecorations";
import { PlainObjectEditor } from "./PlainObjectEditor";
const CodeMirrorObjectEditor = lazy(() =>
  import("./CodeMirror/ObjectEditor").then((module) => ({
    default: module.ObjectEditor,
  })),
);
import {
  handleCodeChange,
  initialCursorPosition,
  initialEditorText,
  isWarning,
  moveFocus,
  numLinesFromCode,
  surfacedErrorMessages,
} from "./utils";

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
  // Classes to apply to the Monaco editor.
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
  fixedOverflowWidgets?: boolean;
  placeholder?: string;
  "aria-label"?: string;
} & WalkAstOptions;

export function ObjectEditor(props: ObjectEditorProps) {
  const isMobile = useIsMobileDevice();
  const codeMirrorEnabled = useCodeMirrorEnabled();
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

  if (codeMirrorEnabled) {
    return (
      <Suspense fallback={null}>
        <CodeMirrorObjectEditor
          // The editor is seeded once, so a new `path` starts a new editor.
          key={props.path}
          {...props}
          defaultValue={valueRef.current}
          onChange={handleChange}
        />
      </Suspense>
    );
  }

  return (
    <ObjectEditorImpl
      {...props}
      defaultValue={valueRef.current}
      onChange={handleChange}
    />
  );
}

function ObjectEditorImpl(props: ObjectEditorProps) {
  const {
    className,
    editorClassname,
    multilineClasses,
    defaultValue,
    defaultInnerText,
    onChange,
    onChangeInnerText,
    onError,
    path,
    fullHeight = false,
    autoFocus = false,
    saveAction,
    disableFind = false,
    enterSaves = false,
    padding = true,
    showLineNumbers = false,
    disableFolding = false,
    validator,
    mode,
    deferErrorsUntilEdit = false,
    shouldSurfaceValidatorErrors = false,
    showTableNames = false,
    size = "md",
    disabled = false,
    fixedOverflowWidgets = true,
    placeholder,
  } = props;

  const [monaco, setMonaco] = useState<Parameters<BeforeMount>[0]>();
  const monacoRef = useRef(monaco);

  const getDocumentRefs = useIdDecorations(monaco, path, showTableNames);

  const saveActionRef = useRef(saveAction);
  useEffect(() => {
    saveActionRef.current = saveAction;
  }, [saveAction]);

  const edited = useRef(false);

  const handleError = useCallback(
    (errors: ConvexValidationError[]) => {
      const validationErrors = surfacedErrorMessages(
        errors,
        shouldSurfaceValidatorErrors,
      );
      const shown = !deferErrorsUntilEdit || edited.current;
      onError?.(validationErrors, shown);

      if (monacoRef.current) {
        setErrorMarkers(
          monacoRef.current,
          shown ? errors : [],
          path,
          shouldSurfaceValidatorErrors,
        );
      }

      return validationErrors.length > 0;
    },
    [deferErrorsUntilEdit, onError, path, shouldSurfaceValidatorErrors],
  );

  // Use state here so we don't recalculate the default value.
  const [defaultValueString] = useState(() =>
    initialEditorText(defaultValue, defaultInnerText, mode),
  );

  const [numLines, setNumLines] = useState(
    numLinesFromCode(defaultValueString),
  );
  const [isEmpty, setIsEmpty] = useState(defaultValueString === "");
  const editorLineHeightRem = (size === "sm" ? 13 : 18) / 16;
  const editorHeight = `${Math.min(Math.max(numLines, 2), 15) * editorLineHeightRem}rem`;

  const handleChange = useCallback(
    (code?: string) => {
      edited.current = true;
      // Hook to inform the parent component of the inner text of the editor.
      onChangeInnerText?.(code ?? "");

      setNumLines(code ? numLinesFromCode(code) : 1);
      setIsEmpty(!code);
      handleCodeChange(
        code,
        mode,
        validator,
        "allowTopLevelUndefined" in props
          ? !!props.allowTopLevelUndefined
          : false,
        shouldSurfaceValidatorErrors,
        handleError,
        onChange,
        getDocumentRefs,
      );
    },
    [
      onChangeInnerText,
      mode,
      validator,
      props,
      shouldSurfaceValidatorErrors,
      handleError,
      onChange,
      getDocumentRefs,
    ],
  );

  const { deploymentsURI, captureMessage } = useContext(DeploymentInfoContext);

  const currentTheme = useCurrentTheme();
  const prefersDark = currentTheme === "dark";

  return (
    <div
      data-testid="objectEditor"
      className={cn(
        // Setting a min-h makes sure the editor is able to properly resize when the
        // parent is resized.
        "relative size-full min-h-4 max-w-full rounded-sm border",
        className,
        disabled && "cursor-not-allowed bg-background-tertiary",
        numLines > 2 && multilineClasses,
      )}
      style={{
        minHeight: 16,
        maxHeight: "100%",
        height: fullHeight ? "100%" : editorHeight,
      }}
      onScroll={(e) => e.stopPropagation()}
    >
      {disabled && (
        <div className="absolute z-10 size-full cursor-not-allowed bg-background-tertiary/20" />
      )}
      {placeholder && isEmpty && !disabled && (
        <div
          className="pointer-events-none absolute z-10 font-mono text-content-secondary italic"
          style={{
            marginTop: 5,
            marginLeft: 11,
            fontSize: size === "sm" ? 12 : undefined,
          }}
        >
          {placeholder}
        </div>
      )}
      <Editor
        height="100%"
        width="100%"
        className={cn(
          padding && "pt-2",
          editorClassname,
          size === "sm" && "mt-px",
          disabled &&
            "disabled cursor-not-allowed bg-background-tertiary text-content-secondary",
        )}
        defaultLanguage="javascript"
        defaultValue={defaultValueString}
        options={{
          ...editorOptions,
          ...(showLineNumbers
            ? {
                lineNumbers: "on",
                lineNumbersMinChars: 5,
                lineDecorationsWidth: 10,
              }
            : {}),
          ...(size === "sm" && {
            fontSize: 12,
            lineHeight: 13,
          }),
          readOnly: disabled,
          domReadOnly: disabled,
          tabIndex: disabled ? -1 : undefined,
          folding: !disableFolding,
          theme: prefersDark ? "vs-dark" : "vs",
          fixedOverflowWidgets,
        }}
        // Never make the path look like a URI scheme.
        path={path.replace(":", "_")}
        onChange={handleChange}
        beforeMount={(m) => {
          m.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
            // Disable all syntax validation and use the results from AST parsing instead.
            noSemanticValidation: true,
            noSyntaxValidation: true,
            noSuggestionDiagnostics: true,
            // The "unused block" diagnostic code.
            diagnosticCodesToIgnore: [7028],
          });
          monacoRef.current = m;
          setMonaco(m);
        }}
        onMount={(editor, m) => {
          // Run the initial validation now that the editor model exists (it's
          // created between `beforeMount` and `onMount`), so error decorations
          // render on first paint even when the default value is invalid.
          monacoRef.current = m;
          handleCodeChange(
            defaultValueString,
            mode,
            validator,
            "allowTopLevelUndefined" in props
              ? !!props.allowTopLevelUndefined
              : false,
            shouldSurfaceValidatorErrors,
            handleError,
            onChange,
            getDocumentRefs,
          );

          registerIdCommands({ monaco: m, deploymentsURI, captureMessage });

          editor.onKeyDown((e) => {
            if (e.keyCode === m.KeyCode.Tab) {
              e.preventDefault();
              moveFocus(!e.shiftKey);
            }
          });

          if (disableFind) {
            editor.addAction({
              id: "find",
              label: "find",
              keybindings: [m.KeyMod.CtrlCmd | m.KeyCode.KeyF],
              run: () => {},
            });
          }

          if (saveAction) {
            const keybindings = [m.KeyMod.CtrlCmd | m.KeyCode.Enter];
            if (enterSaves) {
              keybindings.push(m.KeyCode.Enter);
            }
            editor.addAction({
              id: "saveAction",
              label: "Save value",
              keybindings,
              run() {
                saveActionRef.current?.();
              },
            });
          }

          if (!autoFocus || disabled) {
            return;
          }
          editor.focus();

          const position = initialCursorPosition(
            editor.getValue(),
            defaultValue,
          );
          if (position) {
            editor.setPosition(position);
          }
        }}
        loading={null}
      />
    </div>
  );
}

function setErrorMarkers(
  monaco: Parameters<BeforeMount>[0],
  errors: ConvexValidationError[],
  path: string,
  shouldSurfaceValidatorErrors: boolean,
) {
  const markers = [
    ...errors
      .filter((e) => e instanceof ConvexValidationError && e.loc !== undefined)
      .map((e) => ({
        message: e.message,
        severity: isWarning(e, shouldSurfaceValidatorErrors)
          ? monaco.MarkerSeverity.Warning
          : monaco.MarkerSeverity.Error,

        startLineNumber: e.loc?.start.line ?? 0,
        // Looks like Monaco counts from 1 and Acorn counts from 0
        startColumn: (e.loc?.start.column ?? 0) + 1,
        endLineNumber: e.loc?.end.line ?? 0,
        // Looks like Monaco counts from 1 and Acorn counts from 0
        endColumn: (e.loc?.end.column ?? 0) + 1,
        ...e.markerData,
      })),
  ];
  const model = monaco.editor
    .getModels()
    ?.find((m) => path.replace(":", "_") === m.uri.path.slice(1));
  if (!model) {
    return;
  }
  monaco.editor.setModelMarkers(model, "", markers);
}

export const editorOptions: EditorProps["options"] &
  DiffEditorProps["options"] = {
  tabFocusMode: false,
  automaticLayout: true,
  minimap: { enabled: false },
  overviewRulerBorder: false,
  scrollBeyondLastLine: false,
  find: {
    addExtraSpaceOnTop: false,
    autoFindInSelection: "never",
    seedSearchStringFromSelection: "never",
  },
  lineNumbers: "off",
  glyphMargin: false,
  lineDecorationsWidth: 0,
  lineNumbersMinChars: 0,
  scrollbar: {
    alwaysConsumeMouseWheel: false,
    horizontalScrollbarSize: 8,
    verticalScrollbarSize: 8,
    useShadows: false,
    vertical: "visible",
  },
  suggest: { preview: false },
  hideCursorInOverviewRuler: true,
  quickSuggestions: false,
  parameterHints: { enabled: false },
  suggestOnTriggerCharacters: false,
  snippetSuggestions: "none",
  contextmenu: false,
  codeLens: false,
  disableLayerHinting: true,
  inlayHints: { enabled: "off" },
  inlineSuggest: { enabled: false },
  lightbulb: { enabled: false },
  hover: { above: false },
  guides: {
    bracketPairs: false,
    bracketPairsHorizontal: false,
    highlightActiveBracketPair: false,
    indentation: false,
    highlightActiveIndentation: false,
  },
  bracketPairColorization: { enabled: false },
  matchBrackets: "never",
  tabCompletion: "off",
  selectionHighlight: false,
  occurrencesHighlight: false,
  renderLineHighlight: "none",
};
