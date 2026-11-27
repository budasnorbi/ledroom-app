const { Reader } = require("./index.js");

const reader = new Reader(
  "/Users/norbi/Library/Pioneer/rekordbox/master.db",
  "/Users/norbi/Library/Pioneer/rekordbox/share"
);
let avgTime = 0;
let time = 0;
let d1CurrentTime = 0;
reader.trackChanges(async (changes) => {

 console.log(
    reader.analyzeSongDataFile(changes[4])
  ) 
  /*   const d1SongId = changes[1];
  console.log(d1SongId);
  reader.analyzeSongDataFile(d1SongId); */
});

setTimeout(() => {
  console.log(avgTime);
}, 10000);
