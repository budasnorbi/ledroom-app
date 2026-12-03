import { AppRouter } from "@backend/trpc-server";
import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpLink } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";

/** The app's one query cache (main.tsx provides it to React). */
export const queryClient = new QueryClient();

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
        const data = await window.electron.sendTrpcEvent({
          procedureName,
          data: jsonInput ?? "null"
        });
        return new Response(JSON.stringify({ result: { type: "data", data } }));
      }
    })
  ]
});

/** Query / mutation options and keys per procedure: useQuery(trpc.x.queryOptions(input)). */
export const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
