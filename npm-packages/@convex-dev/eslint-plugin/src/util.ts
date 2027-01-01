import path from "path";
import type { TSESTree } from "@typescript-eslint/types";
import { ASTUtils, ESLintUtils } from "@typescript-eslint/utils";
import type { RuleContext } from "@typescript-eslint/utils/ts-eslint";

// List of Convex function registrars to check for
export const CONVEX_REGISTRARS = [
  "query",
  "mutation",
  "action",
  "internalQuery",
  "internalMutation",
  "internalAction",
];

// Registrars that make a function callable by anyone on the internet.
export const PUBLIC_CONVEX_REGISTRARS = ["query", "mutation", "action"];

// Import sources that resolve to the generated `convex/_generated/server`
// module, whatever relative prefix and extension the project writes.
export const GENERATED_SERVER_SOURCE = /(^|\/)_generated\/server(\.js|\.ts)?$/;

export interface FunctionBuilder {
  /** The Convex registrar this builder stands for, e.g. `internalQuery`. */
  kind: string;
  /** Whether the builder performs the access control check itself. */
  checksAccess: boolean;
}

/** Finds which registrar a callee stands for, or null if it isn’t one. */
export type FunctionBuilderResolver = (
  callee: TSESTree.Identifier,
) => FunctionBuilder | null;

/**
 * Create the function that recognizes Convex registrars in the linted file:
 * the registrars imported from `_generated/server` (under any local name), the
 * builders declared in `settings.convex.functionBuilders`, and anything else
 * named like a registrar.
 */
export function createFunctionBuilderResolver(
  context: Readonly<RuleContext<string, readonly unknown[]>>,
): FunctionBuilderResolver {
  const declared = parseFunctionBuilders(context.settings);
  return (callee) => {
    // The generated import comes first: when a project declares its own `query`
    // builder, the raw `query` must not inherit `checksAccess` from it.
    const imported = importedRegistrar(callee, context);
    if (imported) return { kind: imported, checksAccess: false };

    const builder = declared.get(callee.name);
    if (builder) return builder;

    return CONVEX_REGISTRARS.includes(callee.name)
      ? { kind: callee.name, checksAccess: false }
      : null;
  };
}

/**
 * The registrar that this identifier is imported as from `_generated/server`,
 * e.g. `query` for `rawQuery` in `import { query as rawQuery } from "…"`.
 */
function importedRegistrar(
  identifier: TSESTree.Identifier,
  context: Readonly<RuleContext<string, readonly unknown[]>>,
): string | null {
  const definition = ASTUtils.findVariable(
    context.sourceCode.getScope(identifier),
    identifier.name,
  )?.defs[0];
  if (
    definition?.node.type !== "ImportSpecifier" ||
    definition.parent?.type !== "ImportDeclaration" ||
    !GENERATED_SERVER_SOURCE.test(definition.parent.source.value)
  ) {
    return null;
  }
  const { imported } = definition.node;
  // `import { "query" as rawQuery }` is valid too
  const name = imported.type === "Identifier" ? imported.name : imported.value;
  return CONVEX_REGISTRARS.includes(name) ? name : null;
}

/**
 * Read `settings.convex.functionBuilders`. ESLint doesn’t validate shared
 * settings, so a mistake there would silently turn off checks if we ignored it.
 */
function parseFunctionBuilders(
  settings: Readonly<Record<string, unknown>>,
): Map<string, FunctionBuilder> {
  const { convex } = settings;
  if (convex === undefined) return new Map();
  if (!isRecord(convex)) {
    throw new Error("Invalid `settings.convex`: expected an object");
  }
  const { functionBuilders } = convex;
  if (functionBuilders === undefined) return new Map();
  if (!isRecord(functionBuilders)) {
    throw new Error(
      "Invalid `settings.convex.functionBuilders`: expected an object",
    );
  }

  return new Map(
    Object.entries(functionBuilders).map(([name, value]) => {
      const { kind, checksAccess = false } = isRecord(value)
        ? value
        : { kind: value };
      if (typeof kind !== "string" || !CONVEX_REGISTRARS.includes(kind)) {
        throw new Error(
          `Invalid \`settings.convex.functionBuilders.${name}\`: the kind must be one of ${CONVEX_REGISTRARS.join(", ")}`,
        );
      }
      if (typeof checksAccess !== "boolean") {
        throw new Error(
          `Invalid \`settings.convex.functionBuilders.${name}\`: \`checksAccess\` must be a boolean`,
        );
      }
      return [name, { kind, checksAccess }];
    }),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Helper function to get the handler property from an object expression
 */
export function getHandlerProperty(
  objectExpr: TSESTree.ObjectExpression,
): TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | null {
  const maybeHandler = objectExpr.properties.find(
    (prop) =>
      prop.type === "Property" &&
      prop.key.type === "Identifier" &&
      prop.key.name === "handler",
  ) as TSESTree.Property | undefined;
  if (!maybeHandler) return null;

  const value = unwrapTSExpression(maybeHandler.value);
  if (
    value.type === "ArrowFunctionExpression" ||
    value.type === "FunctionExpression"
  ) {
    return value;
  }

  return null;
}

/**
 * Unwrap TypeScript-only expression wrappers (`as`, `satisfies`, `!`,
 * `<Type>expr`, `expr<Type>`) that don’t change runtime behavior.
 */
export function unwrapTSExpression(node: TSESTree.Node): TSESTree.Node {
  let result = node;
  while (
    result.type === "TSAsExpression" ||
    result.type === "TSSatisfiesExpression" ||
    result.type === "TSNonNullExpression" ||
    result.type === "TSTypeAssertion" ||
    result.type === "TSInstantiationExpression"
  ) {
    result = result.expression;
  }
  return result;
}

export interface RegisteredFunction {
  call: TSESTree.CallExpression;
  callee: TSESTree.Identifier;
  builder: FunctionBuilder;
  /** The object argument (new syntax), or null with the old function syntax. */
  objectArg: TSESTree.ObjectExpression | null;
  handler:
    | TSESTree.ArrowFunctionExpression
    | TSESTree.FunctionExpression
    | null;
}

/**
 * If this expression registers a Convex function with one of `registrars`, or
 * with a builder that stands for one of them (e.g. `mutation({ handler })` or
 * the old `mutation(async (ctx) => {})` syntax), return its parts.
 */
export function getRegisteredFunction(
  node: TSESTree.Node | null | undefined,
  registrars: string[],
  resolveBuilder: FunctionBuilderResolver,
): RegisteredFunction | null {
  if (!node) return null;
  const call = unwrapTSExpression(node);
  if (
    call.type !== "CallExpression" ||
    call.callee.type !== "Identifier" ||
    call.arguments.length !== 1
  ) {
    return null;
  }
  const builder = resolveBuilder(call.callee);
  if (!builder || !registrars.includes(builder.kind)) return null;

  const argument = unwrapTSExpression(call.arguments[0]);
  const objectArg = argument.type === "ObjectExpression" ? argument : null;
  const handler = objectArg
    ? getHandlerProperty(objectArg)
    : argument.type === "ArrowFunctionExpression" ||
        argument.type === "FunctionExpression"
      ? argument
      : null;
  return { call, callee: call.callee, builder, objectArg, handler };
}

const ENTRY_POINT_EXTENSIONS = [
  // ESBuild js loader
  ".js",
  ".mjs",
  ".cjs",
  // ESBuild ts loader
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  // ESBuild jsx loader
  ".jsx",
  // ESBuild supports css, text, json, and more but these file types are not
  // allowed to define entry points.
];

/**
 * Assuming this is only called on files in the convex directory,
 * check return true if the file looks like an entry point.
 * This logic matches convex/src/bundler/index.ts.
 */
export function isEntryPoint(fpath: string) {
  const parsedPath = path.parse(fpath);
  const base = parsedPath.base;

  if (!ENTRY_POINT_EXTENSIONS.some((ext) => fpath.endsWith(ext))) {
    return false;
  } else if (fpath.includes("_generated" + path.sep)) {
    return false;
  } else if (base.startsWith(".")) {
    return false;
  } else if (base.startsWith("#")) {
    return false;
  } else if (base === "schema.ts" || base === "schema.js") {
    return false;
  } else if ((base.match(/\./g) || []).length > 1) {
    return false;
  } else if (fpath.includes(" ")) {
    return false;
  } else {
    return true;
  }
}

export const createRule = ESLintUtils.RuleCreator(
  (name) => `https://docs.convex.dev/eslint#${name}`,
);
