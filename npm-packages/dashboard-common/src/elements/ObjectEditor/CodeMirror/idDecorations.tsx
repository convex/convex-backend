import { javascriptLanguage } from "@codemirror/lang-javascript";
import { StateEffect, StateField, Text } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  hoverTooltip,
  WidgetType,
} from "@codemirror/view";
import { highlightCode } from "@lezer/highlight";
import {
  CopyIcon,
  ExclamationTriangleIcon,
  ExternalLinkIcon,
  Link2Icon,
} from "@radix-ui/react-icons";
import { ReactNode } from "react";
import { createRoot, Root } from "react-dom/client";
import { Button } from "@ui/Button";
import { codeHighlightStyle } from "@common/elements/CodeMirror/theme";
import { stringifyValue } from "@common/lib/stringifyValue";
import { getReferencedTableName, getVisibleTableName } from "@common/lib/utils";
import { copyDocument, DocumentRef, openDocument } from "../useIdDecorations";

export type IdDecorationOptions = {
  prefersDark: boolean;
  showTableNames: boolean;
  tableMapping: Record<number, string>;
  componentId: string | null;
  deploymentsURI: string;
  captureMessage: (message: string, severity: "error") => void;
};

type PlacedRef = DocumentRef & { from: number; to: number; tableName: string };

type IdDecorationState = {
  refs: PlacedRef[];
  options?: IdDecorationOptions;
  decorations: DecorationSet;
};

export const setDocumentRefs = StateEffect.define<{
  refs: DocumentRef[];
  options: IdDecorationOptions;
}>();

// Acorn parsed the code wrapped in parentheses, so columns on the first line
// are one past the editor's.
function literalRange(doc: Text, ref: DocumentRef) {
  const toOffset = (position: { line: number; column: number }) => {
    if (position.line < 1 || position.line > doc.lines) {
      return null;
    }
    const line = doc.line(position.line);
    const offset = line.from + position.column - (position.line === 1 ? 1 : 0);
    return offset >= line.from && offset <= line.to ? offset : null;
  };
  const from = toOffset(ref.loc.start);
  const to = toOffset(ref.loc.end);
  // The lookup resolves after the edit it was made for, so skip literals the
  // user has since changed.
  if (
    from === null ||
    to === null ||
    !doc.sliceString(from, to).includes(ref.id)
  ) {
    return null;
  }
  return { from, to };
}

const idDecorationField = StateField.define<IdDecorationState>({
  create: () => ({ refs: [], decorations: Decoration.none }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDocumentRefs)) {
        const { options } = effect.value;
        const refs = effect.value.refs.flatMap((ref): PlacedRef[] => {
          const range = literalRange(tr.state.doc, ref);
          if (!range) {
            return [];
          }
          const tableName =
            getReferencedTableName(options.tableMapping, ref.id) ?? "";
          return [{ ...ref, ...range, tableName }];
        });
        return {
          refs,
          options,
          decorations: Decoration.set(
            refs.map((ref) =>
              Decoration.widget({
                widget: new IdWidget(
                  options.showTableNames
                    ? `Id<"${getVisibleTableName(ref.tableName)}">`
                    : "Id",
                  ref.doc !== null,
                ),
                side: 1,
              }).range(ref.to),
            ),
            true,
          ),
        };
      }
    }
    if (!tr.docChanged) {
      return value;
    }
    return {
      ...value,
      refs: value.refs.map((ref) => ({
        ...ref,
        from: tr.changes.mapPos(ref.from),
        to: tr.changes.mapPos(ref.to, 1),
      })),
      decorations: value.decorations.map(tr.changes),
    };
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.decorations),
});

class IdWidget extends WidgetType {
  private root?: Root;

  constructor(
    readonly label: string,
    readonly found: boolean,
  ) {
    super();
  }

  eq(other: IdWidget) {
    return other.label === this.label && other.found === this.found;
  }

  toDOM() {
    const span = document.createElement("span");
    span.className = `cm-idWidget ${this.found ? "cm-idWidget-found" : "cm-idWidget-missing"}`;
    this.root = createRoot(span);
    this.root.render(
      <>
        {this.found ? <Link2Icon /> : <ExclamationTriangleIcon />}
        {this.label}
      </>,
    );
    return span;
  }

  destroy() {
    const { root } = this;
    // React can't unmount a root while it is rendering, which is when
    // CodeMirror may destroy widgets.
    queueMicrotask(() => root?.unmount());
  }
}

function IdTooltip({
  doc,
  id,
  tableName,
  options,
}: PlacedRef & { options: IdDecorationOptions }) {
  if (!doc) {
    return (
      <p>
        Document not found. It may be deleted, from another component, or
        another Convex deployment.
      </p>
    );
  }
  const visibleTableName = getVisibleTableName(tableName);
  const codeStyle = { color: options.prefersDark ? "#74b0df" : "#001188" };
  return (
    <>
      <p>
        Document in <code style={codeStyle}>{visibleTableName}</code>, created{" "}
        <code style={codeStyle}>
          {new Date(doc._creationTime as number).toLocaleString()}
        </code>
      </p>
      <div className="flex gap-2">
        {!tableName.startsWith("_") && (
          <Button
            size="xs"
            variant="neutral"
            icon={<ExternalLinkIcon />}
            onClick={() =>
              openDocument({
                id,
                tableName,
                componentId: options.componentId,
                deploymentsURI: options.deploymentsURI,
                captureMessage: options.captureMessage,
              })
            }
          >
            Open in new tab
          </Button>
        )}
        <Button
          size="xs"
          variant="neutral"
          icon={<CopyIcon />}
          onClick={() => copyDocument(stringifyValue(doc, true))}
        >
          Copy Document
        </Button>
      </div>
      <pre className="max-h-72 overflow-auto">
        {highlightedCode(stringifyValue(doc, true, true), options.prefersDark)}
      </pre>
    </>
  );
}

function highlightedCode(code: string, prefersDark: boolean) {
  const nodes: ReactNode[] = [];
  highlightCode(
    code,
    javascriptLanguage.parser.parse(code),
    codeHighlightStyle(prefersDark),
    (text, classes) =>
      nodes.push(
        classes ? (
          <span key={nodes.length} className={classes}>
            {text}
          </span>
        ) : (
          text
        ),
      ),
    () => nodes.push("\n"),
  );
  return nodes;
}

const idTooltip = hoverTooltip((view, pos) => {
  const { refs, options } = view.state.field(idDecorationField);
  const ref = refs.find((r) => pos >= r.from && pos <= r.to);
  if (!ref || !options) {
    return null;
  }
  return {
    pos: ref.from,
    end: ref.to,
    above: false,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-idTooltip";
      const root = createRoot(dom);
      root.render(<IdTooltip {...ref} options={options} />);
      return { dom, destroy: () => queueMicrotask(() => root.unmount()) };
    },
  };
});

const idDecorationTheme = EditorView.baseTheme({
  ".cm-idWidget": {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    marginLeft: "4px",
    fontStyle: "italic",
    verticalAlign: "bottom",
  },
  "&light .cm-idWidget-found": { color: "#001188" },
  "&dark .cm-idWidget-found": { color: "#74b0df" },
  "&light .cm-idWidget-missing": { color: "#cd3131" },
  "&dark .cm-idWidget-missing": { color: "#f44747" },
  ".cm-idTooltip": {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    maxWidth: "32rem",
    padding: "8px",
    fontSize: "12px",
  },
});

export const idDecorations = [idDecorationField, idTooltip, idDecorationTheme];
