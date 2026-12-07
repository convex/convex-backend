import { Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import {
  HighlightStyle,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";

// Token colors from Monaco's `vs` and `vs-dark` themes, so switching editors
// doesn't change how code reads.
const palettes = {
  dark: {
    text: "#d4d4d4",
    keyword: "#569cd6",
    string: "#ce9178",
    number: "#b5cea8",
    property: "#9cdcfe",
    comment: "#6a9955",
    type: "#4ec9b0",
    function: "#dcdcaa",
    invalid: "#f44747",
    brackets: ["#ffd700", "#da70d6", "#179fff"],
  },
  light: {
    text: "#000000",
    keyword: "#0000ff",
    string: "#a31515",
    number: "#098658",
    property: "#0451a5",
    comment: "#008000",
    type: "#267f99",
    function: "#795e26",
    invalid: "#cd3131",
    brackets: ["#0431fa", "#319331", "#7b3814"],
  },
};

function highlightStyle(dark: boolean) {
  const c = dark ? palettes.dark : palettes.light;
  return HighlightStyle.define(
    [
      {
        tag: [tags.keyword, tags.bool, tags.null, tags.atom],
        color: c.keyword,
      },
      { tag: [tags.string, tags.special(tags.string)], color: c.string },
      { tag: [tags.number, tags.integer, tags.float], color: c.number },
      { tag: [tags.propertyName], color: c.property },
      { tag: [tags.comment], color: c.comment },
      { tag: [tags.typeName, tags.className], color: c.type },
      {
        tag: [
          tags.function(tags.variableName),
          tags.function(tags.propertyName),
        ],
        color: c.function,
      },
      { tag: tags.invalid, color: c.invalid },
    ],
    { themeType: dark ? "dark" : "light" },
  );
}

// Monaco's default font on macOS, Windows, and Linux respectively.
export const editorFontFamily =
  'Menlo, Monaco, Consolas, "Droid Sans Mono", "monospace", monospace';

export const editorLineHeight = { sm: 13, md: 18 };

function baseTheme(dark: boolean, size: "sm" | "md") {
  return EditorView.theme(
    {
      "&.cm-editor": {
        color: dark ? palettes.dark.text : palettes.light.text,
        backgroundColor: "var(--color-background-secondary)",
        fontSize: "12px",
        height: "100%",
      },
      "&.cm-focused": { outline: "none" },
      ".cm-scroller": {
        fontFamily: editorFontFamily,
        lineHeight: `${editorLineHeight[size]}px`,
        overflow: "auto",
      },
      ".cm-content": { padding: "0" },
      ".cm-line": { padding: "0 0 0 2px" },
      ".cm-gutters": {
        backgroundColor: "var(--color-background-secondary)",
        color: "var(--color-content-tertiary)",
        border: "none",
      },
      ".cm-lineNumbers .cm-gutterElement": {
        minWidth: "3.5em",
        paddingRight: "10px",
      },
      // Fold markers appear while hovering the gutter, like Monaco's.
      ".cm-foldGutter .cm-gutterElement": {
        opacity: "0",
        transition: "opacity 0.2s",
      },
      ".cm-gutters:hover .cm-foldGutter .cm-gutterElement": { opacity: "1" },
      ".cm-activeLine, .cm-activeLineGutter": {
        backgroundColor: "transparent",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: dark ? "#aeafad" : "#000000",
      },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection":
        { backgroundColor: dark ? "#264f78" : "#add6ff" },
      ".cm-tooltip": {
        fontSize: "12px",
        backgroundColor: "var(--color-background-secondary)",
        color: "var(--color-content-primary)",
        border: "1px solid var(--color-border-transparent)",
        borderRadius: "4px",
      },
      ".cm-panels": {
        backgroundColor: "var(--color-background-tertiary)",
        color: "var(--color-content-primary)",
      },
    },
    { dark },
  );
}

const bracketMarks = [0, 1, 2].map((i) =>
  Decoration.mark({ class: `cm-bracket-${i}` }),
);
const openBrackets = new Set(["{", "[", "("]);
const closeBrackets = new Set(["}", "]", ")"]);

// Colors brackets by nesting depth, cycling through three colors, like
// Monaco's bracket pair colorization. Only the viewport is traversed: brackets
// outside it are balanced except those that are direct children of the nodes
// enclosing its start, so those give the depth there.
function bracketDecorations(view: EditorView) {
  const builder = new RangeSetBuilder<Decoration>();
  const { from, to } = view.viewport;
  const tree = syntaxTree(view.state);
  const start = tree.resolveInner(from, 1);
  let depth = 0;
  for (let node: typeof start | null = start; node; node = node.parent) {
    for (
      let child = node.firstChild;
      child && child.to <= from;
      child = child.nextSibling
    ) {
      if (openBrackets.has(child.name)) {
        depth += 1;
      } else if (closeBrackets.has(child.name)) {
        depth = Math.max(depth - 1, 0);
      }
    }
  }
  tree.iterate({
    from,
    to,
    enter: (node) => {
      if (node.from < from) {
        return;
      }
      if (closeBrackets.has(node.name)) {
        depth = Math.max(depth - 1, 0);
      }
      if (openBrackets.has(node.name) || closeBrackets.has(node.name)) {
        builder.add(node.from, node.to, bracketMarks[depth % 3]);
      }
      if (openBrackets.has(node.name)) {
        depth += 1;
      }
    },
  });
  return builder.finish();
}

const bracketColorizer = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = bracketDecorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = bracketDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

function bracketTheme(dark: boolean) {
  const c = dark ? palettes.dark : palettes.light;
  return EditorView.theme({
    ".cm-bracket-0, .cm-bracket-0 *": { color: c.brackets[0] },
    ".cm-bracket-1, .cm-bracket-1 *": { color: c.brackets[1] },
    ".cm-bracket-2, .cm-bracket-2 *": { color: c.brackets[2] },
  });
}

const highlightStyles = {
  dark: highlightStyle(true),
  light: highlightStyle(false),
};

export function codeHighlightStyle(dark: boolean) {
  return dark ? highlightStyles.dark : highlightStyles.light;
}

export function editorTheme(
  dark: boolean,
  size: "sm" | "md" = "md",
): Extension {
  return [
    baseTheme(dark, size),
    syntaxHighlighting(codeHighlightStyle(dark)),
    bracketColorizer,
    bracketTheme(dark),
  ];
}
