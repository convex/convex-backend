import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { foldGutter, foldKeymap } from "@codemirror/language";
import { Diagnostic, linter } from "@codemirror/lint";
import { EditorState, Prec, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, keymap, tooltips } from "@codemirror/view";
import { useEffect, useMemo, useRef } from "react";
import {
  DiagnosticSeverity,
  getLanguageService,
  JSONSchema,
  TextDocument,
} from "vscode-json-languageservice";
import { editorTheme } from "@common/elements/CodeMirror/theme";
import {
  replaceDoc,
  useCodeMirror,
} from "@common/elements/CodeMirror/useCodeMirror";
import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import { customRoleCompletionSource } from "./customRoleCompletions";

// The JSON language service Monaco's JSON mode is built on, so validation
// messages match the Monaco editor's.
const jsonService = getLanguageService({});

export async function validateStatements(
  text: string,
  schema: JSONSchema,
): Promise<Diagnostic[]> {
  const document = TextDocument.create(
    "inmemory://custom-role-statements.json",
    "json",
    1,
    text,
  );
  const diagnostics = await jsonService.doValidation(
    document,
    jsonService.parseJSONDocument(document),
    // Schema findings and trailing commas are errors, not Monaco's default
    // warnings, because `JSON.parse` rejects them and errors block saving.
    { comments: "error", trailingCommas: "error", schemaValidation: "error" },
    schema,
  );
  return diagnostics.map((d) => ({
    from: document.offsetAt(d.range.start),
    to: document.offsetAt(d.range.end),
    message: typeof d.message === "string" ? d.message : d.message.value,
    severity:
      d.severity === DiagnosticSeverity.Error
        ? "error"
        : d.severity === DiagnosticSeverity.Warning
          ? "warning"
          : "info",
  }));
}

const denyMark = Decoration.mark({ class: "cm-customRoleDeny" });

// Highlights the word inside every `"deny"` so denials stand out.
const denyHighlight = EditorView.decorations.compute(["doc"], (state) => {
  const builder = new RangeSetBuilder<Decoration>();
  const text = state.doc.toString();
  for (const match of text.matchAll(/"deny"/g)) {
    builder.add(match.index + 1, match.index + 5, denyMark);
  }
  return builder.finish();
});

const statementsTheme = EditorView.theme({
  ".cm-scroller": { padding: "8px 0" },
  ".cm-customRoleDeny": {
    backgroundColor: "var(--color-background-errorSecondary)",
    color: "var(--color-content-error) !important",
    borderRadius: "2px",
    fontWeight: "600",
  },
  ".cm-customRoleDeny *": { color: "inherit !important" },
});

export function StatementsEditor({
  value,
  onChange,
  onSave,
  onHasErrorsChange,
  schema,
  readOnly,
}: {
  value: string;
  onChange(value: string): void;
  onSave(): void;
  // Whether the statements have validation errors, which block saving.
  onHasErrorsChange(hasErrors: boolean): void;
  schema: JSONSchema;
  readOnly: boolean;
}) {
  const prefersDark = useCurrentTheme() === "dark";
  const callbacks = useRef({ onChange, onSave, onHasErrorsChange });
  callbacks.current = { onChange, onSave, onHasErrorsChange };

  const extensions = useMemo(
    () => [
      editorTheme(prefersDark),
      statementsTheme,
      json(),
      history(),
      closeBrackets(),
      foldGutter(),
      denyHighlight,
      autocompletion({ override: [customRoleCompletionSource] }),
      linter(
        async (view) => {
          const diagnostics = await validateStatements(
            view.state.doc.toString(),
            schema,
          );
          callbacks.current.onHasErrorsChange(
            diagnostics.some((d) => d.severity === "error"),
          );
          return diagnostics;
        },
        { delay: 200 },
      ),
      // Popups escape the sheet's transformed, clipped container.
      tooltips({ parent: document.body }),
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              callbacks.current.onSave();
              return true;
            },
          },
        ]),
      ),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...completionKeymap,
        ...foldKeymap,
      ]),
      EditorState.readOnly.of(readOnly),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          callbacks.current.onChange(update.state.doc.toString());
        }
      }),
    ],
    [prefersDark, readOnly, schema],
  );

  const { parentRef, view } = useCodeMirror(value, extensions);

  useEffect(() => {
    if (view) {
      replaceDoc(view, value);
    }
  }, [view, value]);

  return <div ref={parentRef} className="size-full" />;
}
