import axios, { isAxiosError } from "axios"

import { t } from "@/lib/i18n"
import type { CatalogPage, GuestInfo, Preview, RequestResult } from "@/lib/types"

// Same origin in production (Express serves the page) and in dev (Vite proxies /api).
const guestHttp = axios.create({ timeout: 15_000 })

/** The server's `{ error }` message, or a fallback for network problems. */
export function errorMessage(err: unknown, fallback = t.somethingWrong): string {
  if (isAxiosError<{ error?: string }>(err)) {
    if (err.response?.data?.error) return err.response.data.error
    if (!err.response) return t.unreachable
  }
  return fallback
}

/** The DJ paused requests (423 from any guest call). */
export function isPaused(err: unknown): boolean {
  return isAxiosError(err) && err.response?.status === 423
}

export function errorStatus(err: unknown): number | undefined {
  return isAxiosError(err) ? err.response?.status : undefined
}

export const guestApi = {
  info: (signal?: AbortSignal) => guestHttp.get<GuestInfo>("/api/info", { signal }).then((r) => r.data),
  preview: (url: string, signal?: AbortSignal) =>
    guestHttp.get<Preview>("/api/preview", { params: { url }, signal }).then((r) => r.data),
  request: (url: string) => guestHttp.post<RequestResult>("/api/request", { url }).then((r) => r.data),
  catalog: (q: string, offset: number, limit: number, signal?: AbortSignal) =>
    guestHttp.get<CatalogPage>("/api/catalog", { params: { q, offset, limit }, signal }).then((r) => r.data),
  requestTrack: (trackId: string) =>
    guestHttp.post<RequestResult>("/api/request", { trackId }).then((r) => r.data),
}

