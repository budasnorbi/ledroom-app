// Shapes of the guest API (song-request/server.js). Keep in sync with the server.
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
}

/** GET /api/catalog?q=&offset=&limit= (guest); 404 when the DJ shares no library. */
export interface CatalogPage {
  /** The order follows what's playing now (else it is by artist). */
  ranked: boolean
  total: number
  tracks: CatalogTrack[]
}

/** GET /api/info (guest): the party's name and whether the DJ paused requests. */
export interface GuestInfo {
  party: string
  paused: boolean
}

/** POST /api/request (guest) */
export interface RequestResult {
  ok: true
  duplicate?: boolean
  message: string
}
