// Shapes of the guest API (src/backend/nest/features/song-request/server.ts). Keep in sync with the server.
// The DJ side lives in LEDroom (Song Requests tab) and uses the server module directly.

export type Source = "youtube" | "soundcloud" | "spotify" | "apple"

export const SOURCE_LABELS: Record<Source, string> = {
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  spotify: "Spotify",
  apple: "Apple Music",
}

/** GET /api/preview?url= (guest) */
export interface Preview {
  source: Source
  url: string
  tag: string
  title: string | null
  author: string | null
  thumb: string | null
  tooLong: boolean
  alreadyRequested: boolean
}

export interface CatalogTrack {
  id: string
  title: string
  artist: string | null
  /** Has artwork at /api/cover/<id>. */
  art: boolean
  /** Browsing (no search): the A-Z index letter of the title, "#" for digits and symbols. */
  letter?: string
}

/** GET /api/catalog?q=&offset=&limit= (guest); 404 when the DJ shares no library. */
export interface CatalogPage {
  /** The order follows what's playing now (else it is by artist). */
  ranked: boolean
  total: number
  tracks: CatalogTrack[]
}

/** GET /api/info (guest): whether the DJ paused requests, and songs per guest per window. */
export interface GuestInfo {
  paused: boolean
  perGuest: number
  windowMin: number
}

/** POST /api/request (guest) */
export interface RequestResult {
  ok: true
  duplicate?: boolean
  message: string
}
