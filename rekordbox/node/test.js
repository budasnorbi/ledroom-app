// Smoke test: needs a publisher - rekordbox with StemMixer installed, or
// `py tools/deckstate_mock.py 20`. Prints the published deck values once a
// second for 10 s (override with a seconds argument), then exits.
const { trackState } = require("./index");

const seconds = Number(process.argv[2] || 10);
const start = Date.now();
let state = null;
let stateCount = 0;

trackState((s) => {
  if (s) {
    state = s;
    stateCount += 1;
  }
});

const deck = (tag, d) =>
  `${tag} pos=${d.positionSec.toFixed(3)} bpm=${d.bpm.toFixed(2)}` +
  ` play=${d.playing ? 1 : 0} id=${d.contentId} fader=${d.fader.toFixed(3)}` +
  ` eq=${d.eqLow.toFixed(3)}/${d.eqMid.toFixed(3)}/${d.eqHi.toFixed(3)}`;

const timer = setInterval(() => {
  const t = ((Date.now() - start) / 1000).toFixed(1);
  if (!state) {
    console.log(
      `t=${t}s waiting for a publisher (rekordbox + StemMixer or tools/deckstate_mock.py)`
    );
    return;
  }
  console.log(
    `t=${t}s xfade=${state.crossfader.toFixed(3)} | ` +
      deck("d1", state.decks[0]) +
      " | " +
      deck("d2", state.decks[1])
  );
}, 1000);

setTimeout(() => {
  clearInterval(timer);
  console.log(
    `callbacks: trackState=${stateCount}` +
      ` over ${(Date.now() - start) / 1000} s`
  );
  process.exit(0);
}, seconds * 1000);
