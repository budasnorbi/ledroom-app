const getAppDataPath = require("appdata-path");
const os = require("os");
const path = require("path");

// rekordbox keeps master.db in %APPDATA%\Pioneer\rekordbox on Windows and in
// ~/Library/Pioneer/rekordbox on macOS (not under Application Support).
const defaultMasterDB =
  process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Pioneer", "rekordbox", "master.db")
    : path.join(getAppDataPath(), "Pioneer", "rekordbox", "master.db");
const decryptKey =
  "402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497";

// Resolves the djmdContent row, or null when no row has that ID. The first
// error (open, key, query, close) rejects; later callbacks are ignored.
function getSongByID(songId, masterDBPath = defaultMasterDB) {
  return new Promise((resolve, reject) => {
    // Loaded on first use: trackChanges/trackState users (e.g. an Electron app)
    // never need this second native module.
    const sqlite3 = require("@journeyapps/sqlcipher");
    let row = null;
    let failed = null;
    const fail = (err) => {
      if (err && !failed) failed = err;
    };
    // A database that failed to open never calls close's callback: settle here.
    const db = new sqlite3.Database(masterDBPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) reject(err);
    });
    db.serialize(() => {
      db.run("PRAGMA cipher_compatibility = 4", fail);
      db.run(`PRAGMA key = '${decryptKey}'`, fail);
      // ID is a VARCHAR column: bind it as text, never paste it into the SQL
      db.get("SELECT * FROM djmdContent WHERE ID = ?", [String(songId)], (err, r) => {
        fail(err);
        row = r || null;
      });
    });
    db.close((err) => {
      fail(err);
      if (failed) reject(failed);
      else resolve(row);
    });
  });
}

// Runtime twins of the enums in index.d.ts (deckstate.h kDsValid* bits), with
// the value -> name entries a TypeScript numeric enum has.
const enumOf = (o) => Object.freeze(Object.assign({}, o, ...Object.entries(o).map(([k, v]) => ({ [v]: k }))));
const ChangeIndexes = enumOf({
  d1ChannelFader: 0, d1Time: 1, d1Tempo: 2, d1IsPlaying: 3, d1SongId: 4, d1LowKnob: 5, d1MidKnob: 6, d1HighKnob: 7,
  d2ChannelFader: 8, d2Time: 9, d2Tempo: 10, d2IsPlaying: 11, d2SongId: 12, d2LowKnob: 13, d2MidKnob: 14, d2HighKnob: 15,
});
const DeckStateValid = enumOf({
  position: 1 << 0, bpm: 1 << 1, pitch: 1 << 2, contentId: 1 << 3, playing: 1 << 4, fader: 1 << 5,
  trim: 1 << 6, eqHi: 1 << 7, eqMid: 1 << 8, eqLow: 1 << 9, cfx: 1 << 10, stems: 1 << 11,
});
const DeckStateGlobalValid = enumOf({ crossfader: 1 << 0 });

const addon = require("./build/Release/rekordbox-reader");

module.exports = {
  trackChanges: addon.trackChanges,
  trackState: addon.trackState,
  getSongByID,
  ChangeIndexes,
  DeckStateValid,
  DeckStateGlobalValid,
};
