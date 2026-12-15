import { act, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";

// The editors load lazily, so tests wait for the first `.cm-editor` to mount.
export async function findEditor(): Promise<EditorView> {
  return waitFor(() => {
    const view = queryEditor();
    if (!view) {
      throw new Error("No code editor rendered");
    }
    return view;
  });
}

export function queryEditor(): EditorView | null {
  const editor = document.querySelector<HTMLElement>(".cm-editor");
  return editor && EditorView.findFromDOM(editor);
}

export function editorText(view: EditorView): string {
  return view.state.doc.toString();
}

export async function setEditorText(view: EditorView, text: string) {
  await act(async () => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    });
  });
}
