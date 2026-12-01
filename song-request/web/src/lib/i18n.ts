// The guest page in the phone's language: Hungarian for Hungarian phones, English for everyone
// else. Server messages are translated by the server (song-request/i18n.js, Accept-Language).

const lang: "en" | "hu" =
  typeof navigator !== "undefined" &&
  /^hu\b/i.test(navigator.languages?.[0] ?? navigator.language ?? "")
    ? "hu"
    : "en"

const EN = {
  title: "Request a song",
  subtitle: "The DJ gets it instantly.",
  searchOrPaste: "Search a song or paste a link",
  pasteLink: "Paste a song link",
  longPressPaste: "Long-press here and tap Paste",
  paste: "Paste",
  clear: "Clear",
  notALink: "That's not a song link. In your music app tap Share → Copy link.",
  clipboardEmpty: "Clipboard is empty. Copy the song link first.",
  longPressAbove: "Long-press the box above and tap Paste.",
  alreadyThere: "Already there!",
  gotIt: "Got it!",
  another: "Request another song",
  send: "Send request",
  anySong: "Not in the list? Any song works",
  step1: "Find the song on YouTube, Spotify, Apple Music or SoundCloud",
  step2a: "Tap ",
  share: "Share",
  copyLink: "Copy link",
  step3: "Come back and paste it in the box above",
  tooLong: "This song is too long for the DJ.",
  onTheList: "Already on the list, no need to send it again.",
  notFound: "Song not found",
  sourceSong: (source: string) => `${source} song`,
  inLibrary: "In the DJ's library",
  fromLibraryFits: "From the DJ's library · fits what's playing now",
  fromLibrary: "From the DJ's library",
  minChars: (n: number) => `Type at least ${n} letters to search.`,
  noneFound: (q: string) =>
    `No "${q}" in the DJ's library. Paste a link to it instead (see below).`,
  libraryEmpty: "The library is empty.",
  request: "Request",
  showMore: (n: number) => `Show more (${n} left)`,
  searching: "Searching",
  somethingWrong: "Something went wrong.",
  unreachable: "Could not reach the DJ. Check your connection and try again.",
  pausedTitle: "Requests are paused",
  pausedText: "The DJ isn't taking requests right now. Check back later!",
}

const HU: typeof EN = {
  title: "Kérj egy számot",
  subtitle: "A DJ azonnal megkapja.",
  searchOrPaste: "Keress egy számot, vagy illessz be egy linket",
  pasteLink: "Illessz be egy számlinket",
  longPressPaste: "Nyomd meg hosszan, és válaszd a Beillesztést",
  paste: "Beillesztés",
  clear: "Törlés",
  notALink:
    "Ez nem számlink. A zenei appban koppints a Megosztás → Link másolása gombra.",
  clipboardEmpty: "A vágólap üres. Előbb másold ki a szám linkjét.",
  longPressAbove: "Nyomd meg hosszan a fenti mezőt, és válaszd a Beillesztést.",
  alreadyThere: "Már megvan!",
  gotIt: "Megvan!",
  another: "Kérek még egy számot",
  send: "Kérés küldése",
  anySong: "Nincs a listán? Bármilyen szám jöhet",
  step1:
    "Keresd meg a számot a YouTube-on, a Spotify-on, az Apple Musicban vagy a SoundCloudon",
  step2a: "Koppints a ",
  share: "Megosztás",
  copyLink: "Link másolása",
  step3: "Gyere vissza, és illeszd be a fenti mezőbe",
  tooLong: "Ez a szám túl hosszú a DJ-nek.",
  onTheList: "Már a listán van, nem kell újra elküldeni.",
  notFound: "A szám nem található",
  sourceSong: (source: string) => `${source}-szám`,
  inLibrary: "A DJ zenetárában",
  fromLibraryFits: "A DJ zenetárából · illik ahhoz, ami most szól",
  fromLibrary: "A DJ zenetárából",
  minChars: (n: number) => `Írj be legalább ${n} betűt a kereséshez.`,
  noneFound: (q: string) =>
    `„${q}” nincs meg a DJ zenetárában. Illessz be inkább egy linket (lásd lent).`,
  libraryEmpty: "A zenetár üres.",
  request: "Kérem",
  showMore: (n: number) => `Továbbiak (még ${n})`,
  searching: "Keresés",
  somethingWrong: "Valami hiba történt.",
  unreachable: "Nem érem el a DJ-t. Ellenőrizd a kapcsolatot, és próbáld újra.",
  pausedTitle: "A számkérés szünetel",
  pausedText: "A DJ most nem fogad kéréseket. Nézz vissza később!",
}

// screen readers and the browser's own translate offer go by the page's language
if (typeof document !== "undefined") document.documentElement.lang = lang

/** The page's texts in the phone's language. */
export const t = lang === "hu" ? HU : EN
export const pageLang = lang
