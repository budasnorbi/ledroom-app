// Guest-facing server messages in Hungarian, for phones whose first language is Hungarian
// (Accept-Language). Everyone else gets the English text. The English message is the key, so the
// server and sources.js keep writing plain English; replies are translated on the way out.

/** [English pattern, Hungarian text ($1… = the pattern's groups)] */
const HU = [
  [/^Scan the QR code at the party to request a song\.$/, 'Olvasd be a QR-kódot a buliban, hogy számot kérhess.'],
  [/^Slow down a moment, then try again\.$/, 'Lassíts egy kicsit, aztán próbáld újra.'],
  [/^Slow down! Too many tries, wait a few minutes\.$/, 'Lassabban! Túl sok próbálkozás, várj pár percet.'],
  [/^Can't find that song\. Is it private or deleted\?$/, 'Nem találom ezt a számot. Lehet, hogy privát, vagy törölték?'],
  [/^Can't find that song on (.+)\.$/, 'Nem találom ezt a számot itt: $1.'],
  [/^Couldn't reach (.+), try again in a moment\.$/, 'Nem érem el: $1. Próbáld újra egy kicsit később.'],
  [/^That song is longer than (\d+) minutes\.$/, 'Ez a szám hosszabb $1 percnél.'],
  [/^Already on the list!$/, 'Már a listán van!'],
  [/^The DJ already has this one!$/, 'Ez már megvan a DJ-nek!'],
  [/^The DJ is swamped right now, try again in a few minutes\.$/, 'A DJ most el van havazva, próbáld újra pár perc múlva.'],
  [/^The request queue is full, try again in a few minutes\.$/, 'Megtelt a kérések sora, próbáld újra pár perc múlva.'],
  [/^Got it! The DJ has your song\.$/, 'Megvan! A DJ megkapta a számodat.'],
  [/^The DJ has not shared a library\.$/, 'A DJ nem osztotta meg a zenetárát.'],
  [/^The DJ's library is not available right now\.$/, 'A DJ zenetára most nem érhető el.'],
  [/^That song isn't in the DJ's library\.$/, 'Ez a szám nincs meg a DJ zenetárában.'],
  [/^The DJ already played that one tonight!$/, 'Ezt a DJ ma este már lejátszotta!'],
  [/^You already asked for this one!$/, 'Ezt már kérted!'],
  [/^Others want it too: (\d+) requests now\. The DJ sees that!$/, 'Mások is kérték: már $1 kérés. A DJ látja!'],
  [
    /^You already requested (\d+) songs, give the others a chance! Try again in a few minutes\.$/,
    'Már kértél $1 számot, adj esélyt másoknak is! Próbáld újra pár perc múlva.',
  ],
  [
    /^You already picked (\d+) songs, give the others a chance! Try again in a few minutes\.$/,
    'Már választottál $1 számot, adj esélyt másoknak is! Próbáld újra pár perc múlva.',
  ],
  [/^Lots of requests from your network right now, try again in a few minutes\.$/, 'Most sok kérés jön a hálózatodról, próbáld újra pár perc múlva.'],
  [/^Requests are paused right now\.$/, 'A számkérés most szünetel.'],
  [
    /^That doesn't look like a YouTube, Spotify, Apple Music or SoundCloud link\.$/,
    'Ez nem tűnik YouTube-, Spotify-, Apple Music- vagy SoundCloud-linknek.',
  ],
  [/^Couldn't open that short link\. Try copying the full link instead\.$/, 'Nem tudom megnyitni ezt a rövid linket. Másold ki inkább a teljes linket.'],
  [/^Only Spotify song links work, not albums, playlists or artists\.$/, 'Csak Spotify-számlinkek működnek, albumok, lejátszási listák és előadók nem.'],
  [/^Only SoundCloud track links work, not playlists or profiles\.$/, 'Csak SoundCloud-számlinkek működnek, lejátszási listák és profilok nem.'],
  [/^Only Apple Music song links work, not albums or playlists\.$/, 'Csak Apple Music-számlinkek működnek, albumok és lejátszási listák nem.'],
  [/^That doesn't look like a video link\.$/, 'Ez nem tűnik videólinknek.'],
];

/** "hu" when the browser's first language is Hungarian, else "en". */
function guestLang(req) {
  const first = String((req.headers && req.headers['accept-language']) || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return first === 'hu' || first.startsWith('hu-') ? 'hu' : 'en';
}

/** A message in the guest's language (unknown messages stay English). */
function translate(text, lang) {
  if (lang !== 'hu' || typeof text !== 'string') return text;
  for (const [re, hu] of HU) {
    if (re.test(text)) return text.replace(re, hu);
  }
  return text;
}

module.exports = { guestLang, translate, HU };
