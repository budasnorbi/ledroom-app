import { QueryClient } from "@tanstack/react-query"

import { errorStatus } from "@/lib/api"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 4xx answers (bad link, rate limit, locked) won't change by asking again.
      retry: (failureCount, err) => {
        const status = errorStatus(err)
        return failureCount < 2 && (status === undefined || status >= 500)
      },
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
})
