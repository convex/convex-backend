const KAPA_WIDGET_SRC = "https://widget.kapa.ai/kapa-widget.bundle.js";

// Widget configuration, read by the widget from its script tag. Additional
// styles are applied to the modal in globals.css.
const KAPA_WIDGET_ATTRIBUTES = {
  "data-modal-title": "Convex AI",
  "data-button-hide": "true",
  "data-website-id": "8dfb3aad-6006-4f56-b2ed-75fa8051db22",
  "data-project-name": "Convex",
  "data-project-color": "#3F5295",
  "data-project-logo":
    "https://img.stackshare.io/service/41143/default_f1d33b63d360437ba28c8ac981dd68d7d2478b22.png",
  "data-color-scheme-selector": ".dark",
  "data-user-analytics-fingerprint-enabled": "false",
  "data-user-analytics-cookie-enabled": "true",
  "data-search-mode-enabled": "true",
};

type Kapa = ((action: string, options?: object) => void) & {
  q?: unknown[][];
};

let widgetScript: HTMLScriptElement | null = null;

// Returns the widget's JS API. Before the widget script has loaded, this
// installs kapa.ai's preinitialization stub, which queues calls for the widget
// to replay once it has rendered.
function getKapa(): Kapa {
  const w = window as unknown as { Kapa?: Kapa };
  if (!w.Kapa) {
    const queue: unknown[][] = [];
    w.Kapa = Object.assign((...args: unknown[]) => queue.push(args), {
      q: queue,
    });
  }
  return w.Kapa;
}

// Starts downloading the kapa.ai widget. Call it when the user shows intent to
// open Ask AI (hovering or highlighting it) so the widget is ready sooner.
export function preloadAskAI() {
  if (widgetScript) {
    return;
  }
  const script = document.createElement("script");
  script.src = KAPA_WIDGET_SRC;
  script.async = true;
  for (const [name, value] of Object.entries(KAPA_WIDGET_ATTRIBUTES)) {
    script.setAttribute(name, value);
  }
  // Lets a later call retry, e.g. after a network error.
  script.onerror = () => {
    script.remove();
    widgetScript = null;
  };
  widgetScript = script;
  document.head.appendChild(script);
}

// Opens the kapa.ai modal, optionally pre-filling and submitting a query. The
// first call loads the widget, and the modal opens once it has rendered.
export function openAskAI(query?: string) {
  preloadAskAI();
  getKapa()("open", query ? { query, submit: true } : undefined);
}
