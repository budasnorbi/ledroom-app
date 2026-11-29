// Finds a supported song link anywhere in pasted/shared text ("Check this out https://… via Spotify").
// The server does the real parsing (and opens short links like on.soundcloud.com / spotify.link);
// this only decides whether there is something worth previewing.
const LINK_RE =
  /(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|soundcloud\.com|spotify\.com|spotify\.link|spoti\.fi|music\.apple\.com|itunes\.apple\.com)\/[^\s"'<>]*/i

export function findLink(text: string): string | null {
  const m = text.slice(0, 2000).match(LINK_RE)
  return m ? m[0] : null
}
