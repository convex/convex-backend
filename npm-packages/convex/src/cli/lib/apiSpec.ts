import { Context } from "../../bundler/context.js";
import { JSONValue, Value } from "../../values/value.js";
import { runSystemQuery } from "./run.js";

const PAGINATED_API_SPEC = "_system/cli/modules:paginatedApiSpec";

// Modules per page. Each page has to fit in one query's 1s of JavaScript
// time, and its cost grows with the number of functions in its modules.
const MODULES_PER_PAGE = 50;

// A push between two pages makes the spec restart. Bounds the restarts when
// pushes keep landing (e.g. `npx convex dev` running against the deployment).
const MAX_ATTEMPTS = 5;

export type FunctionSpec = JSONValue;

type RawFunctionSpec =
  | {
      identifier: string;
      functionType: "Query" | "Mutation" | "Action";
      visibility: JSONValue;
      args: string;
      returns: string;
    }
  | { functionType: "HttpAction"; method: string; path: string };

type PaginatedApiSpecPage = {
  page: RawFunctionSpec[];
  isDone: boolean;
  continueCursor: string;
  // Opaque token that changes on every push.
  version: string | null;
};

type RunApiSpecQuery = (
  functionName: string,
  args: Record<string, Value>,
) => Promise<Value>;

/**
 * Returns the functions and HTTP routes of a deployment, in the JSON format of
 * `npx convex function-spec`.
 */
export async function fetchApiSpec(
  ctx: Context,
  args: {
    deploymentUrl: string;
    adminKey: string;
    componentPath: string | undefined;
  },
): Promise<FunctionSpec[]> {
  const runQuery: RunApiSpecQuery = (functionName, functionArgs) =>
    runSystemQuery(ctx, {
      deploymentUrl: args.deploymentUrl,
      adminKey: args.adminKey,
      functionName,
      componentPath: args.componentPath,
      args: functionArgs,
    });
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const result = await fetchAllPages(runQuery);
    if (result !== "pushed") {
      return result;
    }
  }
  return await ctx.crash({
    exitCode: 1,
    errorType: "transient",
    printedMessage: `The deployment's functions changed ${MAX_ATTEMPTS} times while fetching the function spec. Try again once pushes have stopped.`,
  });
}

async function fetchAllPages(
  runQuery: RunApiSpecQuery,
): Promise<FunctionSpec[] | "pushed"> {
  const functions: FunctionSpec[] = [];
  let cursor: string | null = null;
  let firstVersion: string | null | undefined = undefined;
  while (true) {
    const page = (await runQuery(PAGINATED_API_SPEC, {
      paginationOpts: { cursor, numItems: MODULES_PER_PAGE },
    })) as PaginatedApiSpecPage;
    if (firstVersion === undefined) {
      firstVersion = page.version;
    } else if (page.version !== firstVersion) {
      return "pushed";
    }
    for (const fn of page.page) {
      functions.push(
        fn.functionType === "HttpAction"
          ? fn
          : {
              ...fn,
              args: JSON.parse(fn.args),
              returns: JSON.parse(fn.returns),
            },
      );
    }
    if (page.isDone) {
      return functions;
    }
    cursor = page.continueCursor;
  }
}
