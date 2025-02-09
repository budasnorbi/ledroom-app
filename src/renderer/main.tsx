import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { trpc } from "./utils/trpc";

import { httpLink } from "@trpc/client";
import "./style.css";

function Index() {
  const [queryClient] = useState(() => new QueryClient());
  const [trpcClient] = useState(() =>
    trpc.createClient({
      links: [
        httpLink({
          url: "",
          fetch: async (path) => {
            if (typeof path !== "string") {
              throw new Error("Unexpected input format");
            }
            const mockUrl = new URL("http://dummy" + path);
            const procedureName = mockUrl.pathname.replace("/", "");
            const jsonInput = mockUrl.searchParams.get("input");
            const data = await window.electron.sendTrpcEvent({
              procedureName,
              data: jsonInput ?? "null"
            });
            return new Response(JSON.stringify({ result: { type: "data", data } }));
          }
        })
      ],
      transformer: undefined
    })
  );

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </trpc.Provider>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Index />
  </React.StrictMode>
);
