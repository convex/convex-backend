import * as Comlink from "comlink";
import type { TypeScriptWorker } from "./typescriptWorker";

export const QUERY_EDITOR_PATH = "/queryEditor.ts";

let worker: Promise<Comlink.Remote<TypeScriptWorker>> | undefined;

// A TypeScript language service in a web worker, shared by every custom query
// editor so the libs are only parsed once per page.
export function getTypeScriptWorker() {
  if (!worker) {
    const remote = Comlink.wrap<TypeScriptWorker>(
      new Worker(new URL("./typescriptWorker", import.meta.url), {
        type: "module",
      }),
    );
    // A failed start is dropped so the next editor retries it.
    worker = remote.initialize().then(
      () => remote,
      (error) => {
        worker = undefined;
        throw error;
      },
    );
  }
  return worker;
}
