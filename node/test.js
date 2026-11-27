const { trackChanges } = require("rekordbox-reader");
let currentDate = Date.now();
trackChanges((changes) => {
  const [
    d1ChannelFader,
    d1Time,
    d1Tempo,
    d1IsPlaying,
    d1SongId,
    d1LowKnob,
    d1MIdKnob,
    d1HighKnob,
    d2ChannelFader,
    d2Time,
    d2Tempo,
    d2IsPlaying,
    d2SongId,
    d2LowKnob,
    d2MIdKnob,
    d2HighKnob,
  ] = changes;
  console.clear();
  console.log(Date.now() - currentDate);
  currentDate = Date.now();

   console.log({
    d1ChannelFader,
/*     d1Time,
    d1Tempo,
    d1IsPlaying,
    d1SongId,
    d1LowKnob,
    d1MIdKnob,
    d1HighKnob, */
  });
  console.log({
    d2ChannelFader,
/*     d2Time,
    d2Tempo,
    d2IsPlaying,
    d2SongId,
    d2LowKnob,
    d2MIdKnob,
    d2HighKnob, */
  }); 
});
 
