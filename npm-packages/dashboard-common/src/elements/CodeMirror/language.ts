import { json } from "@codemirror/lang-json";
import { javascript } from "@codemirror/lang-javascript";
import { Extension } from "@codemirror/state";

// The languages the dashboard's code viewers highlight.
export type CodeLanguage = "json" | "javascript" | "typescript" | "plaintext";

export function languageExtension(language: CodeLanguage): Extension {
  switch (language) {
    case "json":
      return json();
    case "javascript":
      return javascript();
    case "typescript":
      return javascript({ typescript: true });
    case "plaintext":
      return [];
  }
}
