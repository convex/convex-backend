import { Compartment, EditorState, Extension, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useRef, useState } from "react";

// Mounts an `EditorView` into the element the returned ref is attached to.
// `initialDoc` seeds the view and `onCreate` runs once on the new view;
// `extensions` is reconfigured in place whenever its identity changes, so
// callers should memoize it.
export function useCodeMirror(
  initialDoc: string,
  extensions: Extension,
  onCreate?: (view: EditorView) => void,
) {
  const [view, setView] = useState<EditorView>();
  const [compartment] = useState(() => new Compartment());
  const initial = useRef({ doc: initialDoc, extensions, onCreate });

  const parentRef = useCallback(
    (parent: HTMLDivElement | null) => {
      if (!parent) {
        return;
      }
      const v = new EditorView({
        parent,
        state: EditorState.create({
          doc: initial.current.doc,
          extensions: [
            compartment.of(initial.current.extensions),
            defaultAccessibleName,
          ],
        }),
      });
      initial.current.onCreate?.(v);
      setView(v);
      return () => {
        v.destroy();
        setView(undefined);
      };
    },
    [compartment],
  );

  useEffect(() => {
    view?.dispatch({ effects: compartment.reconfigure(extensions) });
  }, [view, compartment, extensions]);

  return { parentRef, view };
}

// Names the editor for assistive technology when its caller doesn't, since an
// unnamed `role="textbox"` fails accessibility checks.
const defaultAccessibleName = Prec.lowest(
  EditorView.contentAttributes.of({ "aria-label": "Editor content" }),
);

export function replaceDoc(view: EditorView, doc: string) {
  if (view.state.doc.toString() !== doc) {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: doc },
    });
  }
}
