/**
 * Fake tRPC for UI tests. A test describes the backend per procedure:
 *
 *   { looks: { useQuery: () => ({ data: [] }) }, saveLooks: { useMutation: () => ({ mutate }) },
 *     useUtils: () => ({ looks: { setData, invalidate }, client: { ledPlay: { mutate } } }) }
 *
 * and mocks both modules the components use:
 *
 *   vi.mock("@render/utils/trpc", async () => (await import("./trpc-mock")).trpcModule({ ... }));
 *   vi.mock("@tanstack/react-query", async (actual) =>
 *     (await import("./trpc-mock")).reactQueryModule(await actual()));
 *
 * useQuery(trpc.x.queryOptions(input)) then returns the test's `x.useQuery(input)`,
 * queryClient.setQueryData(trpc.x.queryKey(input), v) calls `useUtils().x.setData(input, v)`, and so on.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { PLUGIN_IDS } from "@backend/nest/features/plugins/plugins";

type Api = Record<string, any>;

/** What tests leave out: every plugin is on. */
const DEFAULTS: Api = {
  plugins: { useQuery: () => ({ data: PLUGIN_IDS.map((id) => ({ id, enabled: true })) }) }
};
let api: Api = {};
const utils = (): Api => api.useUtils?.() ?? {};

interface Options {
  __proc: string;
  __input: unknown;
  queryKey: unknown[];
}

const key = (proc: string, input: unknown) => [[proc], { input }];
const procOf = (k: unknown[]) => (k[0] as string[])[0];
const inputOf = (k: unknown[]) => (k[1] as { input: unknown } | undefined)?.input;

export function trpcModule(backend: Api) {
  api = { ...DEFAULTS, ...backend };
  const trpc = new Proxy(
    {},
    {
      get: (_, proc: string) => ({
        queryOptions: (input: unknown, opts?: object) => ({
          ...opts,
          __proc: proc,
          __input: input,
          queryKey: key(proc, input)
        }),
        mutationOptions: (opts?: object) => ({ ...opts, __proc: proc }),
        queryKey: (input?: unknown) => key(proc, input),
        queryFilter: (input?: unknown) => ({ queryKey: key(proc, input) })
      })
    }
  );
  const op = (k: unknown[], name: string, ...rest: unknown[]) =>
    utils()[procOf(k)]?.[name]?.(inputOf(k), ...rest);
  const queryClient = {
    invalidateQueries: async (filter: { queryKey: unknown[] }) => op(filter.queryKey, "invalidate"),
    setQueryData: (k: unknown[], value: unknown) => op(k, "setData", value),
    getQueryData: (k: unknown[]) =>
      op(k, "getData") ?? (procOf(k) === "plugins" ? api.plugins.useQuery().data : undefined),
    fetchQuery: async (o: Options) => utils()[o.__proc]?.fetch?.(o.__input, o),
    prefetchQuery: async (o: Options) => utils()[o.__proc]?.prefetch?.(o.__input, o)
  };
  const trpcClient = new Proxy({}, { get: (_, proc: string) => utils().client?.[proc] ?? {} });
  return { trpc, queryClient, trpcClient };
}

export function reactQueryModule(actual: Api) {
  return {
    ...actual,
    useQuery: (o: Options) =>
      o.__proc ? api[o.__proc].useQuery(o.__input, o) : actual.useQuery(o),
    useMutation: (o: Options) => (o.__proc ? api[o.__proc].useMutation(o) : actual.useMutation(o)),
    useQueries: ({ queries }: { queries: Options[] }) =>
      queries.map((q) => api[q.__proc].useQuery(q.__input, q))
  };
}
