import type { VirtualTypeScriptEnvironment } from "@typescript/vfs";
import * as Comlink from "comlink";
import {
  compileQueryFile,
  completionsAt,
  createQueryEnvironment,
  lintsAt,
  quickInfoAt,
  setFile,
  signatureHelpAt,
} from "./queryEnvironment";

let env: VirtualTypeScriptEnvironment | undefined;

function getEnv() {
  if (!env) {
    throw new Error("The TypeScript worker is used before `initialize`.");
  }
  return env;
}

const typescriptWorker = {
  initialize() {
    env = createQueryEnvironment();
  },
  updateFile({ path, code }: { path: string; code: string }) {
    setFile(getEnv(), path, code);
  },
  getLints({ path }: { path: string }) {
    return lintsAt(getEnv(), path);
  },
  getAutocompletion({
    path,
    pos,
    explicit,
  }: {
    path: string;
    pos: number;
    explicit: boolean;
  }) {
    return completionsAt(getEnv(), path, pos, explicit);
  },
  getHover({ path, pos }: { path: string; pos: number }) {
    return quickInfoAt(getEnv(), path, pos);
  },
  getSignatureHelp({ path, pos }: { path: string; pos: number }) {
    return signatureHelpAt(getEnv(), path, pos);
  },
  compile(path: string) {
    return compileQueryFile(getEnv(), path);
  },
};

export type TypeScriptWorker = typeof typescriptWorker;

Comlink.expose(typescriptWorker);
