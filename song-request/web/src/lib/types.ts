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

/** POST /api/request (guest) */
export interface RequestResult {
  ok: true
  duplicate?: boolean
  message: string
}
