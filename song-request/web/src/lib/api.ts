import axios, { isAxiosError } from "axios"

import type { Preview, RequestResult } from "@/lib/types"

// Same origin in production (Express serves the page) and in dev (Vite proxies /api).
const guestHttp = axios.create({ timeout: 15_000 })

/** The server's `{ error }` message, or a fallback for network problems. */
export function errorMessage(err: unknown, fallback = "Something went wrong."): string {
  if (isAxiosError<{ error?: string }>(err)) {
    if (err.response?.data?.error) return err.response.data.error
    if (!err.response) return "Could not reach the DJ. Check your connection and try again."
  }
  return fallback
}

export function errorStatus(err: unknown): number | undefined {
  return isAxiosError(err) ? err.response?.status : undefined
}

export const guestApi = {
  preview: (url: string, signal?: AbortSignal) =>
    guestHttp.get<Preview>("/api/preview", { params: { url }, signal }).then((r) => r.data),
  request: (url: string) => guestHttp.post<RequestResult>("/api/request", { url }).then((r) => r.data),
}

