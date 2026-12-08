import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript, typescriptLanguage } from "@codemirror/lang-javascript";
import { foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { linter } from "@codemirror/lint";
import { search, searchKeymap } from "@codemirror/search";
import { EditorSelection, Prec } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  tooltips,
} from "@codemirror/view";
import { highlightCode } from "@lezer/highlight";
import { useEffect, useMemo, useRef, useState } from "react";
import { Loading } from "@ui/Loading";
import {
  codeHighlightStyle,
  editorFontFamily,
  editorTheme,
} from "@common/elements/CodeMirror/theme";
import { useCodeMirror } from "@common/elements/CodeMirror/useCodeMirror";
import { signatureHelp } from "./signatureHelp";
import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import type { QuickInfo } from "@common/features/functionRunner/lib/queryEnvironment";
import {
  getTypeScriptWorker,
  QUERY_EDITOR_PATH,
} from "@common/features/functionRunner/lib/typescriptEnvironment";

// The editor's own text has to reach the worker before compiling, since
// syncing edits to it is asynchronous.
export async function compileQuery(code: string) {
  const worker = await getTypeScriptWorker();
  await worker.updateFile({ path: QUERY_EDITOR_PATH, code });
  return worker.compile(QUERY_EDITOR_PATH);
}

export function QueryEditor({
  code,
  onChange,
  onRun,
  files,
}: {
  code: string;
  onChange(code: string): void;
  onRun(): void;
  // Type definitions the query typechecks against, by path.
  files: Record<string, string>;
}) {
  const [worker, setWorker] = useState<Worker>();
  const initialCode = useRef(code);
  useEffect(() => {
    void (async () => {
      const w = await getTypeScriptWorker();
      // Linting starts as soon as the editor mounts, so the worker needs the
      // editor's text first.
      await w.updateFile({
        path: QUERY_EDITOR_PATH,
        code: initialCode.current,
      });
      // The worker proxy is callable, so it must not be passed to `setWorker`
      // directly, where it would be called as a state updater.
      setWorker(() => w);
    })();
  }, []);

  useEffect(() => {
    if (!worker) {
      return;
    }
    for (const [path, content] of Object.entries(files)) {
      void worker.updateFile({ path, code: content });
    }
  }, [worker, files]);

  return worker ? (
    <QueryEditorView
      worker={worker}
      code={code}
      onChange={onChange}
      onRun={onRun}
    />
  ) : (
    <Loading />
  );
}

type Worker = Awaited<ReturnType<typeof getTypeScriptWorker>>;

// The language features run in the worker, which holds the TypeScript
// compiler, so nothing here imports `typescript`.
function typescriptExtensions(worker: Worker, prefersDark: boolean) {
  const path = QUERY_EDITOR_PATH;
  return [
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        void worker.updateFile({ path, code: update.state.doc.toString() });
      }
    }),
    linter(() => worker.getLints({ path })),
    autocompletion({
      override: [
        ({ pos, explicit }) =>
          worker.getAutocompletion({ path, pos, explicit }),
      ],
    }),
    signatureHelp((pos) => worker.getSignatureHelp({ path, pos })),
    hoverTooltip(async (_view, pos) => {
      const info = await worker.getHover({ path, pos });
      return info
        ? {
            pos: info.from,
            end: info.to,
            create: () => ({ dom: renderQuickInfo(info, prefersDark) }),
          }
        : null;
    }),
  ];
}

function QueryEditorView({
  worker,
  code,
  onChange,
  onRun,
}: {
  worker: Worker;
  code: string;
  onChange(code: string): void;
  onRun(): void;
}) {
  const prefersDark = useCurrentTheme() === "dark";
  const callbacks = useRef({ onChange, onRun });
  callbacks.current = { onChange, onRun };

  const extensions = useMemo(
    () => [
      editorTheme(prefersDark),
      javascript({ typescript: true }),
      history(),
      drawSelection(),
      indentOnInput(),
      closeBrackets(),
      highlightSpecialChars(),
      search({ top: true }),
      foldGutter(),
      typescriptExtensions(worker, prefersDark),
      tooltips({ parent: document.body }),
      quickInfoTheme,
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              callbacks.current.onRun();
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
        ...searchKeymap,
        ...foldKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          callbacks.current.onChange(update.state.doc.toString());
        }
      }),
    ],
    [worker, prefersDark],
  );

  const { parentRef } = useCodeMirror(code, extensions, (view) => {
    const line = view.state.doc.line(Math.min(10, view.state.doc.lines));
    view.dispatch({ selection: EditorSelection.cursor(line.from) });
  });

  return <div ref={parentRef} className="size-full pt-2" />;
}

const quickInfoTheme = EditorView.theme({
  ".cm-quickInfo": {
    maxWidth: "40rem",
    maxHeight: "20rem",
    overflow: "auto",
    padding: "4px 8px",
    fontSize: "12px",
  },
  ".cm-quickInfo pre": {
    fontFamily: editorFontFamily,
    whiteSpace: "pre-wrap",
  },
  ".cm-quickInfo p": { marginTop: "4px" },
});

function renderQuickInfo(
  { signature, documentation }: QuickInfo,
  prefersDark: boolean,
) {
  const dom = document.createElement("div");
  dom.className = "cm-quickInfo";
  if (signature) {
    const pre = dom.appendChild(document.createElement("pre"));
    highlightCode(
      signature,
      typescriptLanguage.parser.parse(signature),
      codeHighlightStyle(prefersDark),
      (text, classes) => {
        const span = pre.appendChild(document.createElement("span"));
        span.className = classes;
        span.textContent = text;
      },
      () => pre.appendChild(document.createTextNode("\n")),
    );
  }
  if (documentation) {
    const p = dom.appendChild(document.createElement("p"));
    p.textContent = documentation;
  }
  return dom;
}
