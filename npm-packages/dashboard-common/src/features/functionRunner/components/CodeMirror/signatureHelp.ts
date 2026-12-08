import { StateEffect, StateField } from "@codemirror/state";
import {
  EditorView,
  keymap,
  showTooltip,
  Tooltip,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import type { SignatureHelp } from "@common/features/functionRunner/lib/queryEnvironment";
import { editorFontFamily } from "@common/elements/CodeMirror/theme";

type Help = { pos: number; help: SignatureHelp };

const setHelp = StateEffect.define<Help | null>();

const helpField = StateField.define<Help | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setHelp)) {
        return effect.value;
      }
    }
    return value && tr.docChanged
      ? { ...value, pos: tr.changes.mapPos(value.pos) }
      : value;
  },
  provide: (field) =>
    showTooltip.from(field, (value): Tooltip | null =>
      value
        ? {
            pos: value.pos,
            above: true,
            create: () => ({ dom: renderSignature(value.help) }),
          }
        : null,
    ),
});

function renderSignature(help: SignatureHelp) {
  const dom = document.createElement("div");
  dom.className = "cm-signatureHelp";
  const signature = dom.appendChild(document.createElement("code"));
  signature.append(help.prefix);
  help.parameters.forEach((parameter, i) => {
    if (i > 0) {
      signature.append(help.separator);
    }
    const span = signature.appendChild(document.createElement("span"));
    span.textContent = parameter;
    if (i === help.activeParameter) {
      span.className = "cm-signatureHelp-active";
    }
  });
  signature.append(help.suffix);
  if (help.documentation) {
    dom.appendChild(document.createElement("p")).textContent =
      help.documentation;
  }
  return dom;
}

// Typing `(` or `,` opens the hint, like Monaco; once open, it follows the
// cursor until it leaves the call.
function opensHelp(update: ViewUpdate) {
  let opens = false;
  update.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    if (/[(,]/.test(inserted.toString())) {
      opens = true;
    }
  });
  return opens;
}

export function signatureHelp(
  getSignatureHelp: (pos: number) => Promise<SignatureHelp | null>,
) {
  const requester = ViewPlugin.fromClass(
    class {
      request = 0;
      pending = false;
      timeout: ReturnType<typeof setTimeout> | undefined;

      constructor(readonly view: EditorView) {}

      update(update: ViewUpdate) {
        const moved = update.docChanged || update.selectionSet;
        const dismissed = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(setHelp) && e.value === null),
        );
        const open = update.state.field(helpField) !== null;
        const follow =
          !dismissed &&
          (((open || this.pending) && moved) || opensHelp(update));
        // A pending result describes a position the cursor has left, or a
        // hint that was closed, so it is dropped.
        if (moved || dismissed) {
          this.cancel();
        }
        if (!follow) {
          return;
        }
        const request = this.request;
        this.pending = true;
        // Edits reach the worker from an update listener, which runs after
        // this plugin, so the request waits for the edit to be sent first.
        this.timeout = setTimeout(async () => {
          const pos = this.view.state.selection.main.head;
          try {
            const help = await getSignatureHelp(pos);
            if (request === this.request) {
              this.view.dispatch({
                effects: setHelp.of(help && { pos, help }),
              });
            }
          } finally {
            if (request === this.request) {
              this.pending = false;
            }
          }
        }, 50);
      }

      cancel() {
        clearTimeout(this.timeout);
        this.request += 1;
        this.pending = false;
      }

      destroy() {
        this.cancel();
      }
    },
  );

  return [
    helpField,
    requester,
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (view.state.field(helpField) === null) {
            return false;
          }
          view.dispatch({ effects: setHelp.of(null) });
          return true;
        },
      },
    ]),
    EditorView.theme({
      ".cm-signatureHelp": {
        maxWidth: "40rem",
        padding: "4px 8px",
        fontSize: "12px",
      },
      ".cm-signatureHelp code": {
        fontFamily: editorFontFamily,
        whiteSpace: "pre-wrap",
      },
      ".cm-signatureHelp-active": { fontWeight: "bold" },
      ".cm-signatureHelp p": { marginTop: "4px" },
    }),
  ];
}
