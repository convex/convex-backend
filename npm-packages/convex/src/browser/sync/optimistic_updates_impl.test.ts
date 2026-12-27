import { expect, test } from "vitest";
import {
  makeFunctionReference,
  type FunctionReference,
} from "../../server/api.js";
import {
  OptimisticQueryResults,
  type QueryResultsMap,
} from "./optimistic_updates_impl.js";
import { serializePathAndArgs } from "./udf_path_utils.js";

test("getAllQueries matches canonical names and preserves loading results", () => {
  const query = makeFunctionReference<"query">("tasks/list:default");
  const alias = makeFunctionReference<"query">("tasks/list.js");
  const args1 = { listId: "a" };
  const args2 = { listId: "b" };
  const args3 = { listId: "c" };
  const serverResults: QueryResultsMap = new Map([
    [
      serializePathAndArgs("tasks/list:default", args1),
      {
        udfPath: "tasks/list:default",
        args: args1,
        result: { success: true, value: [1], logLines: [] },
      },
    ],
    [
      serializePathAndArgs("unrelated:query", args2),
      {
        udfPath: "unrelated:query",
        args: args2,
        result: { success: true, value: [2], logLines: [] },
      },
    ],
    [
      serializePathAndArgs("tasks/list:default", args3),
      {
        udfPath: "tasks/list:default",
        args: args3,
        result: {
          success: false,
          errorMessage: "Still loading",
          logLines: [],
        },
      },
    ],
  ]);
  const optimisticResults = new OptimisticQueryResults();
  optimisticResults.ingestQueryResultsFromServer(serverResults, new Set());
  optimisticResults.applyOptimisticUpdate((store) => {
    const expected = [
      { args: args1, value: [1] },
      { args: args3, value: undefined },
    ];
    expect(store.getAllQueries(query)).toEqual(expected);
    expect(store.getAllQueries(alias)).toEqual(expected);
    expect(
      store.getAllQueries(makeFunctionReference<"query">("missing")),
    ).toEqual([]);

    store.setQuery(query, args1, undefined);
    store.setQuery(query, args2, [4]);
    expect(store.getAllQueries(alias)).toEqual([
      { args: args1, value: undefined },
      { args: args3, value: undefined },
      { args: args2, value: [4] },
    ]);
  }, 1);

  // Replay the same update after the next server transition.
  optimisticResults.ingestQueryResultsFromServer(serverResults, new Set());
  optimisticResults.ingestQueryResultsFromServer(serverResults, new Set([1]));
  optimisticResults.applyOptimisticUpdate((store) => {
    expect(store.getAllQueries(alias)).toEqual([
      { args: args1, value: [1] },
      { args: args3, value: undefined },
    ]);
  }, 2);
});

test("getAllQueries validates references even when no results are stored", () => {
  const results = new OptimisticQueryResults();
  const query = makeFunctionReference<"query">("tasks/list");
  const invalid = {} as FunctionReference<"query">;

  results.applyOptimisticUpdate((store) => {
    expect(store.getAllQueries(query)).toEqual([]);
    expect(() => store.getAllQueries(invalid)).toThrow(/not a functionReference/);
  }, 1);
});
