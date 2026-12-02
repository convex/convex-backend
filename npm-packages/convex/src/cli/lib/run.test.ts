import { expect, test, vi } from "vitest";
import { oneoffContext } from "../../bundler/context.js";
import type { PaginationOptions } from "../../server/index.js";
import { runSystemPaginatedQuery } from "./run.js";

const documents = Array.from({ length: 25_000 }, (_, n) => ({ n }));
const readPage = vi.fn(({ cursor, numItems }: PaginationOptions) => {
  if (numItems > 8_192) {
    throw new Error(
      `Array length is too long (${numItems} > maximum length 8192)`,
    );
  }
  const start = cursor === null ? 0 : Number(cursor);
  const end = start + numItems;
  return {
    page: documents.slice(start, end),
    continueCursor: String(end),
    isDone: end >= documents.length,
  };
});

vi.mock("../../browser/index.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BaseConvexClient: class {
    private paginationOpts!: PaginationOptions;

    constructor(
      _url: string,
      private readonly onChange: (tokens: string[]) => void,
    ) {}

    setAdminAuth() {}

    subscribe(
      _name: string,
      { paginationOpts }: { paginationOpts: PaginationOptions },
    ) {
      this.paginationOpts = paginationOpts;
      this.onChange(["tableData"]);
      return { unsubscribe: () => {} };
    }

    localQueryResultByToken() {
      return readPage(this.paginationOpts);
    }

    close() {}
  },
}));

test("fetches a large data limit and its lookahead across bounded pages", async () => {
  const ctx = await oneoffContext({ skipAuth: true });

  const rows = await runSystemPaginatedQuery(ctx, {
    deploymentUrl: "http://127.0.0.1:3210",
    adminKey: "test-key",
    functionName: "_system/cli/tableData",
    componentPath: "",
    args: { table: "messages", order: "desc" },
    limit: 20_001,
  });

  expect(readPage.mock.calls.flat()).toEqual([
    { cursor: null, numItems: 8_192 },
    { cursor: "8192", numItems: 8_192 },
    { cursor: "16384", numItems: 3_617 },
  ]);
  expect(rows).toEqual(documents.slice(0, 20_001));
});

test("lists without a limit in bounded pages", async () => {
  readPage.mockClear();
  const ctx = await oneoffContext({ skipAuth: true });

  const rows = await runSystemPaginatedQuery(ctx, {
    deploymentUrl: "http://127.0.0.1:3210",
    adminKey: "test-key",
    functionName: "_system/cli/tables",
    componentPath: "",
    args: {},
  });

  expect(readPage).toHaveBeenCalledTimes(4);
  expect(rows).toEqual(documents);
});
