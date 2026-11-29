// Smoke test: needs a publisher - rekordbox with StemMixer installed, or
// `py tools/deckstate_mock.py 20`. Prints the published deck values once a
// second for 10 s (override with a seconds argument), then exits.
const { trackChanges, trackState } = require("./index");

const seconds = Number(process.argv[2] || 10);
const start = Date.now();
let changes = null;
let state = null;
let changeCount = 0;
let stateCount = 0;

trackChanges((c) => {
  if (c.length === 16) {
    changes = c;
    changeCount += 1;
  }
});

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
  if (changes) {
    console.log(
      `last trackChanges: d1 pos=${changes[1].toFixed(3)} play=${changes[3]}` +
        ` id=${changes[4]} | d2 pos=${changes[9].toFixed(3)} play=${changes[11]}` +
        ` id=${changes[12]}`
    );
  }
  console.log(
    `callbacks: trackChanges=${changeCount} trackState=${stateCount}` +
      ` over ${(Date.now() - start) / 1000} s`
  );
  process.exit(0);
}, seconds * 1000);
