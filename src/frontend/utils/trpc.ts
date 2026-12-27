import { AppRouter } from "@backend/trpc-server";
import { MutationCache, QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpLink } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { saveFailed } from "./save-failed";

/** Mutations that save the show: a failure must be seen. */
const SAVES = ["ledUpsertRegion", "updateSongSettings", "saveLooks"];

/** The app's one query cache (main.tsx provides it to React). */
export const queryClient = new QueryClient({
  // calls go over IPC: without a network they must run too, not wait for it
  defaultOptions: { queries: { networkMode: "always" }, mutations: { networkMode: "always" } },
  mutationCache: new MutationCache({
    onError: (error, _input, _context, { options }) => {
      const [path] = (options.mutationKey ?? []) as string[][];
      if (path?.some((name) => SAVES.includes(name))) saveFailed(error);
    }
  })
});

/**
 * tRPC over Electron IPC: httpLink builds the request, the fetch below hands it to
 * the main process (window.electron.sendTrpcEvent) instead of the network.
 */
export const trpcClient = createTRPCClient<AppRouter>({
  links: [
    httpLink({
      url: "",
      fetch: async (path, init) => {
        if (typeof path !== "string") throw new Error("Unexpected input format");
        const procedureName = new URL("http://dummy" + path).pathname.replace("/", "");
        // Queries carry input in the querystring; mutations carry it in the
        // POST body. Prefer the body so mutation input isn't dropped.
        const bodyInput = typeof init?.body === "string" ? init.body : null;
        const jsonInput = bodyInput ?? new URL("http://dummy" + path).searchParams.get("input");
        let data: unknown;
        try {
          data = await window.electron.sendTrpcEvent({ procedureName, data: jsonInput ?? "null" });
        } catch (error) {
          // the DJ reads these: only what the backend said, not Electron's prefix
          const said = (error as Error).message.replace(
            /^Error invoking remote method 'trpc': (\w*Error: )?/,
            ""
          );
          throw new Error(said, { cause: error });
        }
        return new Response(JSON.stringify({ result: { type: "data", data } }));
      }
    })
  ]
});

/** Query / mutation options and keys per procedure: useQuery(trpc.x.queryOptions(input)). */
export const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
