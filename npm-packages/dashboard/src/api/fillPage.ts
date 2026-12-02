type CursorPage<T> = {
  items: T[];
  pagination: { hasMore: boolean; nextCursor?: string | null };
};

const MAX_REQUESTS_PER_PAGE = 10;

export async function fetchFilledPage<T, Page extends CursorPage<T>>(
  fetchPage: (cursor: string | undefined, limit: number) => Promise<Page>,
  cursor: string | undefined,
  limit: number,
): Promise<Page> {
  let page = await fetchPage(cursor, limit);
  const items = [...page.items];
  for (
    let requests = 1;
    requests < MAX_REQUESTS_PER_PAGE &&
    items.length < limit &&
    page.pagination.hasMore &&
    page.pagination.nextCursor;
    requests++
  ) {
    page = await fetchPage(page.pagination.nextCursor, limit - items.length);
    items.push(...page.items);
  }
  return { ...page, items };
}

export const fillPageMiddleware =
  (useSWRNext: any) => (key: any, fetcher: any, config: any) => {
    const fillingFetcher = fetcher
      ? (fetchKey: any) => {
          const [prefix, path, init] = fetchKey;
          const query = init?.params?.query;
          if (!query?.limit) {
            return fetcher(fetchKey);
          }
          return fetchFilledPage(
            (cursor, limit): Promise<CursorPage<unknown>> =>
              fetcher([
                prefix,
                path,
                {
                  ...init,
                  params: {
                    ...init.params,
                    query: { ...query, cursor, limit },
                  },
                },
              ]),
            query.cursor,
            query.limit,
          );
        }
      : fetcher;
    return useSWRNext(key, fillingFetcher, config);
  };
