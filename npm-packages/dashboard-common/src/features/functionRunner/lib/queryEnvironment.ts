import {
  createSystem,
  createVirtualTypeScriptEnvironment,
  VirtualTypeScriptEnvironment,
} from "@typescript/vfs";
import type { CompletionResult } from "@codemirror/autocomplete";
import type { Diagnostic } from "@codemirror/lint";
import ts from "typescript";
import typescriptLibFiles from "../../../lib/generated/typescriptLibFiles.json";
import { CONVEX_SERVER_FILES } from "./queryEditorFiles";

// The editor files are keyed by `file://` URIs; the virtual file system uses
// absolute paths.
function toPath(uri: string) {
  const path = uri.replace(/^file:\/\//, "");
  return path.startsWith("/") ? path : `/${path}`;
}

const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Node10,
  isolatedModules: true,
  strict: true,
};

// A TypeScript environment holding the Convex server types the custom query
// editor typechecks against.
export function createQueryEnvironment() {
  const fsMap = new Map<string, string>(Object.entries(typescriptLibFiles));
  for (const [uri, content] of Object.entries(CONVEX_SERVER_FILES)) {
    fsMap.set(toPath(uri), content);
  }
  return createVirtualTypeScriptEnvironment(
    createSystem(fsMap),
    Object.keys(CONVEX_SERVER_FILES).map(toPath),
    ts,
    compilerOptions,
  );
}

// Compiles `path` to the JavaScript that runs as the custom query.
export function compileQueryFile(
  env: VirtualTypeScriptEnvironment,
  path: string,
) {
  return env.languageService.getEmitOutput(path).outputFiles[0].text;
}

// TypeScript creates and updates files through separate calls.
export function setFile(
  env: VirtualTypeScriptEnvironment,
  path: string,
  code: string,
) {
  if (env.getSourceFile(path)) {
    env.updateFile(path, code);
  } else {
    env.createFile(path, code);
  }
}

const severities: Record<ts.DiagnosticCategory, Diagnostic["severity"]> = {
  [ts.DiagnosticCategory.Error]: "error",
  [ts.DiagnosticCategory.Warning]: "warning",
  [ts.DiagnosticCategory.Suggestion]: "info",
  [ts.DiagnosticCategory.Message]: "info",
};

export function lintsAt(
  env: VirtualTypeScriptEnvironment,
  path: string,
): Diagnostic[] {
  if (!env.getSourceFile(path)) {
    return [];
  }
  return [
    ...env.languageService.getSyntacticDiagnostics(path),
    ...env.languageService.getSemanticDiagnostics(path),
  ].flatMap((d) =>
    d.start === undefined || d.length === undefined
      ? []
      : [
          {
            from: d.start,
            to: d.start + d.length,
            severity: severities[d.category],
            message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
          },
        ],
  );
}

// TypeScript's element kinds, by the CodeMirror completion type whose icon
// they use.
const completionTypes: Record<string, string> = {
  [ts.ScriptElementKind.memberFunctionElement]: "method",
  [ts.ScriptElementKind.memberVariableElement]: "property",
  [ts.ScriptElementKind.memberGetAccessorElement]: "property",
  [ts.ScriptElementKind.memberSetAccessorElement]: "property",
  [ts.ScriptElementKind.functionElement]: "function",
  [ts.ScriptElementKind.localFunctionElement]: "function",
  [ts.ScriptElementKind.variableElement]: "variable",
  [ts.ScriptElementKind.localVariableElement]: "variable",
  [ts.ScriptElementKind.letElement]: "variable",
  [ts.ScriptElementKind.parameterElement]: "variable",
  [ts.ScriptElementKind.constElement]: "constant",
  [ts.ScriptElementKind.classElement]: "class",
  [ts.ScriptElementKind.interfaceElement]: "interface",
  [ts.ScriptElementKind.typeElement]: "type",
  [ts.ScriptElementKind.enumElement]: "enum",
  [ts.ScriptElementKind.moduleElement]: "namespace",
  [ts.ScriptElementKind.keyword]: "keyword",
};

// Completions for the identifier ending at `pos`, or for the member after a
// `.`. Without `explicit`, nothing is offered elsewhere, such as after a space.
export function completionsAt(
  env: VirtualTypeScriptEnvironment,
  path: string,
  pos: number,
  explicit: boolean,
): CompletionResult | null {
  const before = env.getSourceFile(path)?.text.slice(0, pos);
  if (before === undefined) {
    return null;
  }
  const word = /\w*$/.exec(before)![0];
  if (!word && !before.endsWith(".") && !explicit) {
    return null;
  }
  const info = env.languageService.getCompletionsAtPosition(path, pos, {});
  if (!info) {
    return null;
  }
  return {
    from: pos - word.length,
    options: info.entries
      .filter((entry) => entry.kind !== ts.ScriptElementKind.warning)
      .map((entry) => ({
        label: entry.name,
        type: completionTypes[entry.kind],
        // `sortText` ranks locals before members before globals.
        boost: -Number(entry.sortText) || 0,
      })),
  };
}

export type QuickInfo = {
  from: number;
  to: number;
  signature: string;
  documentation: string;
};

export function quickInfoAt(
  env: VirtualTypeScriptEnvironment,
  path: string,
  pos: number,
): QuickInfo | null {
  const info = env.languageService.getQuickInfoAtPosition(path, pos);
  if (!info) {
    return null;
  }
  return {
    from: info.textSpan.start,
    to: info.textSpan.start + info.textSpan.length,
    signature: ts.displayPartsToString(info.displayParts),
    documentation: ts.displayPartsToString(info.documentation),
  };
}

export type SignatureHelp = {
  prefix: string;
  parameters: string[];
  separator: string;
  suffix: string;
  activeParameter: number;
  documentation: string;
};

// The signature of the call `pos` is inside, with the argument at `pos`
// marked active, like Monaco's parameter hints.
export function signatureHelpAt(
  env: VirtualTypeScriptEnvironment,
  path: string,
  pos: number,
): SignatureHelp | null {
  const help = env.languageService.getSignatureHelpItems(path, pos, {});
  const item = help?.items[help.selectedItemIndex];
  if (!help || !item) {
    return null;
  }
  return {
    prefix: ts.displayPartsToString(item.prefixDisplayParts),
    parameters: item.parameters.map((p) =>
      ts.displayPartsToString(p.displayParts),
    ),
    separator: ts.displayPartsToString(item.separatorDisplayParts),
    suffix: ts.displayPartsToString(item.suffixDisplayParts),
    activeParameter: help.argumentIndex,
    documentation: ts.displayPartsToString(item.documentation),
  };
}
