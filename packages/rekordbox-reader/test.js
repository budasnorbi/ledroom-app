const trackChanges = require("./build/Release/rekordbox-reader");

const labels = [
  "d1ChannelFader",
  "d1Time",
  "d1Tempo",
  "d1IsPlaying",
  "d1SongId",
  "d1LowKnob",
  "d1MidKnob",
  "d1HighKnob",
  "d2ChannelFader",
  "d2Time",
  "d2Tempo",
  "d2IsPlaying",
  "d2SongId",
  "d2LowKnob",
  "d2MidKnob",
  "d2HighKnob"
];

console.log("Waiting for Rekordbox...");

trackChanges((changes) => {
  process.stdout.write("\x1B[H");
  if (changes === null) {
    process.stdout.write("Rekordbox disconnected, waiting...\n");
    return;
  }
  process.stdout.write(
    "--- Rekordbox State ---\n" +
      labels
        .map((label, i) => `  ${label.padEnd(16)} ${String(changes[i]).padEnd(20)}`)
        .join("\n") +
      "\n"
  );
});
