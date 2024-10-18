const fs = require("fs");
const { getSongDetails, getSongBeats } = require("./phrase-parser");
const sqlite3 = require("@journeyapps/sqlcipher").verbose();

class Reader {
  constructor(dbPath, analyzedFolderPath) {
    this.dbPath = dbPath;
    this.analyzedFolderPath = analyzedFolderPath;
    this.decryptKey =
      "402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497";
  }

  trackChanges = require("./build/Release/rekordbox-reader");

  getSongByID(songId) {
    return new Promise((res, rej) => {
      const db = new sqlite3.Database(this.dbPath, (error) => {
        if (error) {
          rej(error);
        }
      });

      db.serialize(() => {
        db.run("PRAGMA cipher_compatibility = 4", (result, error) => {
          if (error) {
            rej(error);
          }
        });

        db.run(`PRAGMA key = '${this.decryptKey}'`, (result, error) => {
          if (error) {
            rej(error);
          }
        });

        db.get(
          `SELECT * FROM djmdContent WHERE ID = '${songId}'`,
          (err, row) => {
            if (err) {
              rej(err);
            }
            if (row) {
              res(row);
            } else {
              res(null);
            }
          }
        );
      });

      db.close((error) => {
        if (error) {
          rej(error);
        }
      });
    });
  }

  async getSongAnalyzedData(songId) {
    const song = await this.getSongByID(songId);
    if (!song) {
      return null;
    }

    const fileName = `${
      this.analyzedFolderPath
    }/${song.AnalysisDataPath.replace(".DAT", ".EXT")}`;

    let buffer = null;

    try {
      buffer = fs.readFileSync(fileName);
    } catch {
      buffer = null;
    }

    if (!buffer) {
      return null;
    }

    return getSongDetails(buffer);
  }

  async getSongBeats(songId) {
    const song = await this.getSongByID(songId);
    if (!song) {
      return null;
    }

    const fileName = `${this.analyzedFolderPath}/${song.AnalysisDataPath}`;

    let buffer = null;

    try {
      buffer = fs.readFileSync(fileName);
    } catch {
      buffer = null;
    }

    if (!buffer) {
      return null;
    }

    return getSongBeats(buffer);
  }
}

module.exports = {
  trackChanges: require("./build/Release/rekordbox-reader"),
  Reader,
};
