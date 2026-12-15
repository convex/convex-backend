import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { Diagnostic, setDiagnostics } from "@codemirror/lint";
import { search, searchKeymap } from "@codemirror/search";
import { EditorSelection, EditorState, Prec, Text } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  KeyBinding,
  keymap,
  lineNumbers,
  tooltips,
} from "@codemirror/view";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@ui/cn";
import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";
import {
  editorLineHeight,
  editorTheme,
} from "@common/elements/CodeMirror/theme";
import { useCodeMirror } from "@common/elements/CodeMirror/useCodeMirror";
import type { ObjectEditorProps } from "../ObjectEditor";
import { ConvexValidationError, LiteralNode } from "../ast/types";
import { idDecorations, setDocumentRefs } from "./idDecorations";
import { useDocumentRefs } from "../useIdDecorations";
import {
  handleCodeChange,
  initialCursorPosition,
  initialEditorText,
  isWarning,
  moveFocus,
  numLinesFromCode,
  surfacedErrorMessages,
} from "../utils";

export function ObjectEditor(props: ObjectEditorProps) {
  const {
    className,
    editorClassname,
    multilineClasses,
    defaultValue,
    defaultInnerText,
    mode,
    fullHeight = false,
    autoFocus = false,
    disableFind = false,
    enterSaves = false,
    padding = true,
    showLineNumbers = false,
    disableFolding = false,
    size = "md",
    disabled = false,
    fixedOverflowWidgets = true,
    placeholder,
  } = props;

  const latestProps = useRef(props);
  latestProps.current = props;
  const edited = useRef(false);

  const [initialText] = useState(() =>
    initialEditorText(defaultValue, defaultInnerText, mode),
  );
  const [numLines, setNumLines] = useState(numLinesFromCode(initialText));
  const [isEmpty, setIsEmpty] = useState(initialText === "");
  const editorHeight = `${
    Math.min(Math.max(numLines, 2), 15) * (editorLineHeight[size] / 16)
  }rem`;

  const prefersDark = useCurrentTheme() === "dark";
  const { setIds, documentRefs, tableMapping, componentId } = useDocumentRefs();
  const { deploymentsURI, captureMessage } = useContext(DeploymentInfoContext);

  const extensions = useMemo(() => {
    const saveKeys: KeyBinding[] = [
      { key: "Mod-Enter", run: runSaveAction(latestProps) },
      ...(enterSaves
        ? [{ key: "Enter", run: runSaveAction(latestProps) }]
        : []),
    ];
    return [
      editorTheme(prefersDark, size),
      disabled
        ? EditorView.theme({
            "&.cm-editor, .cm-gutters": {
              backgroundColor: "var(--color-background-tertiary)",
              color: "var(--color-content-secondary)",
            },
          })
        : [],
      javascript(),
      idDecorations,
      history(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      closeBrackets(),
      highlightSpecialChars(),
      autocompletion({ activateOnTyping: false }),
      disableFind ? [] : search({ top: true }),
      showLineNumbers ? lineNumbers() : [],
      disableFolding ? [] : foldGutter(),
      Prec.highest(
        keymap.of([
          ...saveKeys,
          { key: "Tab", run: () => (moveFocus(true), true) },
          { key: "Shift-Tab", run: () => (moveFocus(false), true) },
          ...(disableFind ? [{ key: "Mod-f", run: () => true }] : []),
        ]),
      ),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...completionKeymap,
        ...(disableFind ? [] : searchKeymap),
        ...(disableFolding ? [] : foldKeymap),
      ]),
      EditorState.readOnly.of(disabled),
      EditorView.editable.of(!disabled),
      EditorView.contentAttributes.of({
        ...(latestProps.current["aria-label"]
          ? { "aria-label": latestProps.current["aria-label"] }
          : {}),
        ...(disabled ? { tabindex: "-1" } : {}),
      }),
      // Error popups escape the dialogs and panels the editor sits in.
      fixedOverflowWidgets ? tooltips({ parent: document.body }) : [],
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) {
          return;
        }
        edited.current = true;
        const code = update.state.doc.toString();
        latestProps.current.onChangeInnerText?.(code);
        setNumLines(code ? numLinesFromCode(code) : 1);
        setIsEmpty(!code);
        validate(
          update.view,
          code,
          latestProps.current,
          edited.current,
          setIds,
        );
      }),
    ];
  }, [
    prefersDark,
    size,
    disabled,
    enterSaves,
    disableFind,
    disableFolding,
    showLineNumbers,
    fixedOverflowWidgets,
    setIds,
  ]);

  const { parentRef, view } = useCodeMirror(
    initialText,
    extensions,
    (createdView) => {
      validate(createdView, initialText, latestProps.current, false, setIds);
      if (!autoFocus || disabled) {
        return;
      }
      createdView.focus();
      const position = initialCursorPosition(initialText, defaultValue);
      if (position) {
        const line = createdView.state.doc.line(position.lineNumber);
        // Positions use 1-based columns, and column 0 (the empty line of an
        // empty object) is clamped to the start of the line.
        createdView.dispatch({
          selection: EditorSelection.cursor(
            Math.min(line.from + Math.max(position.column - 1, 0), line.to),
          ),
        });
      }
    },
  );

  useEffect(() => {
    if (!view || !documentRefs) {
      return;
    }
    view.dispatch({
      effects: setDocumentRefs.of({
        refs: documentRefs,
        options: {
          prefersDark,
          showTableNames: props.showTableNames ?? false,
          tableMapping: tableMapping ?? {},
          componentId,
          deploymentsURI,
          captureMessage,
        },
      }),
    });
  }, [
    view,
    documentRefs,
    prefersDark,
    props.showTableNames,
    tableMapping,
    componentId,
    deploymentsURI,
    captureMessage,
  ]);

  return (
    <div
      data-testid="objectEditor"
      className={cn(
        // Setting a min-h makes sure the editor is able to properly resize when the
        // parent is resized.
        "relative flex size-full min-h-4 max-w-full flex-col rounded-sm border",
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
      {placeholder && isEmpty && !disabled && (
        <div
          className="pointer-events-none absolute z-10 font-mono text-content-secondary italic"
          style={{
            marginTop: padding ? 8 : 0,
            marginLeft: 4,
            fontSize: 12,
            lineHeight: `${editorLineHeight[size]}px`,
          }}
        >
          {placeholder}
        </div>
      )}
      <div
        ref={parentRef}
        className={cn(
          // Grows to fill the container instead of taking its full height, so
          // `mt-px` doesn't push the editor over the container's bottom border.
          "min-h-0 w-full flex-1",
          padding && "pt-2",
          editorClassname,
          size === "sm" && "mt-px",
          disabled && "cursor-not-allowed",
        )}
      />
    </div>
  );
}

function runSaveAction(latestProps: { current: ObjectEditorProps }) {
  return () => {
    const { saveAction } = latestProps.current;
    if (!saveAction) {
      return false;
    }
    saveAction();
    return true;
  };
}

function validate(
  view: EditorView,
  code: string,
  props: ObjectEditorProps,
  edited: boolean,
  getDocumentRefs: (ids: LiteralNode[]) => void,
) {
  const shouldSurfaceValidatorErrors =
    props.shouldSurfaceValidatorErrors ?? false;
  handleCodeChange(
    code,
    props.mode,
    props.validator,
    "allowTopLevelUndefined" in props ? !!props.allowTopLevelUndefined : false,
    shouldSurfaceValidatorErrors,
    (errors) => {
      const messages = surfacedErrorMessages(
        errors,
        shouldSurfaceValidatorErrors,
      );
      const shown = !props.deferErrorsUntilEdit || edited;
      props.onError?.(messages, shown);
      const diagnostics = shown
        ? toDiagnostics(view.state.doc, errors, shouldSurfaceValidatorErrors)
        : [];
      // Diagnostics can't be dispatched from inside the update that produced
      // this code, so they follow it in a separate transaction.
      queueMicrotask(() => {
        if (view.state.doc.toString() === code) {
          view.dispatch(setDiagnostics(view.state, diagnostics));
        }
      });
      return messages.length > 0;
    },
    props.onChange,
    getDocumentRefs,
  );
}

// Acorn locations have 1-based lines and 0-based columns.
function offsetOf(doc: Text, position: { line: number; column: number }) {
  const line = doc.line(Math.min(Math.max(position.line, 1), doc.lines));
  return Math.min(line.from + Math.max(position.column, 0), line.to);
}

function toDiagnostics(
  doc: Text,
  errors: ConvexValidationError[],
  shouldSurfaceValidatorErrors: boolean,
): Diagnostic[] {
  return errors.flatMap((e) => {
    if (!(e instanceof ConvexValidationError) || e.loc === undefined) {
      return [];
    }
    let from = offsetOf(doc, e.loc.start);
    let to = offsetOf(doc, e.loc.end);
    if (from === to) {
      // Mark the character at the error so a zero-width error is visible.
      const line = doc.lineAt(from);
      if (to < line.to) {
        to += 1;
      } else if (from > line.from) {
        from -= 1;
      }
    }
    const { link } = e;
    return [
      {
        from,
        to,
        message: e.message,
        severity: isWarning(e, shouldSurfaceValidatorErrors)
          ? "warning"
          : "error",
        ...(link
          ? {
              renderMessage: () => {
                const el = document.createElement("span");
                el.textContent = `${e.message} `;
                const a = document.createElement("a");
                a.href = link.url;
                a.target = "_blank";
                a.rel = "noreferrer";
                a.textContent = link.label;
                a.className = "underline";
                a.style.color = "var(--color-content-link)";
                el.appendChild(a);
                return el;
              },
            }
          : {}),
      },
    ];
  });
}
