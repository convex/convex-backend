import { EditorState, Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { foldGutter } from "@codemirror/language";
import { MergeView } from "@codemirror/merge";
import { search, searchKeymap } from "@codemirror/search";
import { useCallback, useEffect, useMemo } from "react";
import type {
  HighlightLines,
  ReadonlyCodeDiffProps,
  ReadonlyCodeProps,
} from "@common/elements/ReadonlyCode";
import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import { editorTheme } from "./CodeMirror/theme";
import { CodeLanguage, languageExtension } from "./CodeMirror/language";
import { replaceDoc, useCodeMirror } from "./CodeMirror/useCodeMirror";

type Height = NonNullable<ReadonlyCodeProps["height"]>;

const highlightedLine = Decoration.line({ class: "cm-highlightedLine" });

function highlightLinesExtension(range: HighlightLines): Extension {
  return EditorView.decorations.compute(["doc"], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    const last = Math.min(range.endLineNumber, state.doc.lines);
    for (let n = Math.max(range.startLineNumber, 1); n <= last; n++) {
      builder.add(
        state.doc.line(n).from,
        state.doc.line(n).from,
        highlightedLine,
      );
    }
    return builder.finish();
  });
}

function heightTheme(height: Height): Extension {
  if (height.type === "parent") {
    return EditorView.theme({ "&.cm-editor": { height: "100%" } });
  }
  return EditorView.theme({
    "&.cm-editor": {
      height: "auto",
      maxHeight:
        height.maxHeightRem === undefined
          ? "none"
          : `${height.maxHeightRem}rem`,
    },
  });
}

function readonlyExtensions({
  language,
  prefersDark,
  disableLineNumbers,
  height,
}: {
  language: CodeLanguage;
  prefersDark: boolean;
  disableLineNumbers: boolean;
  height: Height;
}): Extension {
  return [
    editorTheme(prefersDark),
    heightTheme(height),
    // The editor stays focusable so text can be selected and searched, but
    // shows no caret since nothing can be typed.
    EditorState.readOnly.of(true),
    EditorView.theme({
      ".cm-cursorLayer": { display: "none" },
      ".cm-highlightedLine": { backgroundColor: "rgb(243, 176, 28, 0.3)" },
    }),
    EditorView.lineWrapping,
    highlightSpecialChars(),
    search({ top: true }),
    keymap.of(searchKeymap),
    disableLineNumbers ? [] : [lineNumbers(), foldGutter()],
    languageExtension(language),
  ];
}

export function ReadonlyCodeEditor({
  code,
  language = "json",
  highlightLines,
  height = { type: "parent" },
  disableLineNumbers = false,
}: ReadonlyCodeProps) {
  const prefersDark = useCurrentTheme() === "dark";
  const heightKey = JSON.stringify(height);
  const highlightKey = JSON.stringify(highlightLines ?? null);

  const extensions = useMemo(
    () => [
      readonlyExtensions({
        language,
        prefersDark,
        disableLineNumbers,
        height: JSON.parse(heightKey),
      }),
      highlightLines ? highlightLinesExtension(highlightLines) : [],
    ],
    // `highlightLines` and `height` are often object literals; compare by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [language, prefersDark, disableLineNumbers, heightKey, highlightKey],
  );

  const { parentRef, view } = useCodeMirror(code, extensions);

  useEffect(() => {
    if (view) {
      replaceDoc(view, code);
    }
  }, [view, code]);

  useEffect(() => {
    // `scrollIntoView` also scrolls the editor's scrollable ancestors, so it
    // only runs when there is a highlighted range to reveal.
    if (!view || !highlightLines) {
      return;
    }
    const lineNumber = Math.max(
      Math.min(highlightLines.startLineNumber, view.state.doc.lines),
      1,
    );
    view.dispatch({
      effects: EditorView.scrollIntoView(view.state.doc.line(lineNumber).from, {
        y: "start",
        // Keeps a few lines of context above a highlighted range.
        yMargin: 54,
      }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, highlightKey]);

  return (
    <div
      ref={parentRef}
      style={{ height: height.type === "parent" ? "100%" : undefined }}
    />
  );
}

export function ReadonlyCodeDiffEditor({
  originalCode,
  modifiedCode,
  language = "json",
  height = { type: "parent" },
}: ReadonlyCodeDiffProps) {
  const prefersDark = useCurrentTheme() === "dark";
  const heightKey = JSON.stringify(height);

  const parentRef = useCallback(
    (parent: HTMLDivElement | null) => {
      if (!parent) {
        return;
      }
      const extensions = readonlyExtensions({
        language,
        prefersDark,
        disableLineNumbers: false,
        height: { type: "content" },
      });
      const parsedHeight: Height = JSON.parse(heightKey);
      const mergeView = new MergeView({
        a: {
          doc: originalCode,
          extensions: [
            extensions,
            EditorView.contentAttributes.of({ "aria-label": "Original code" }),
          ],
        },
        b: {
          doc: modifiedCode,
          extensions: [
            extensions,
            EditorView.contentAttributes.of({ "aria-label": "Modified code" }),
          ],
        },
        parent,
        highlightChanges: true,
        gutter: true,
      });
      mergeView.dom.style.height =
        parsedHeight.type === "parent" ? "100%" : "auto";
      mergeView.dom.style.maxHeight =
        parsedHeight.type === "content" &&
        parsedHeight.maxHeightRem !== undefined
          ? `${parsedHeight.maxHeightRem}rem`
          : "";
      mergeView.dom.style.overflow = "auto";
      return () => mergeView.destroy();
    },
    [originalCode, modifiedCode, language, prefersDark, heightKey],
  );

  return (
    <div
      ref={parentRef}
      style={{ height: height.type === "parent" ? "100%" : undefined }}
    />
  );
}
