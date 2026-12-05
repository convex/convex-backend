import { createContext, useContext } from "react";

// Selects the CodeMirror implementation of the dashboard's code editors over
// the Monaco one. Defaults to Monaco where no provider sets it.
export const CodeMirrorEnabledContext = createContext(false);

export function useCodeMirrorEnabled() {
  return useContext(CodeMirrorEnabledContext);
}
