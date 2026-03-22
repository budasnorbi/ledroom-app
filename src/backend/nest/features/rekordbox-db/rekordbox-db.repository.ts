import sqlite3 from "@journeyapps/sqlcipher";
import { Injectable } from "@nestjs/common";
import getAppDataPath from "appdata-path";
import path from "path";
import { DjmdContent, DjmdContentSchema, SongsList, SongsListSchema } from "./table.types";

const sqlite3DB = sqlite3.verbose();

@Injectable()
export class RekordboxRepository {
  private databasePath = path.join(getAppDataPath(), "Pioneer", "rekordbox", "master.db");

  private async openDB(): Promise<sqlite3.Database> {
    const db = await new Promise<sqlite3.Database>((res, rej) => {
      const _db = new sqlite3DB.Database(this.databasePath, (error) => {
        if (error) rej(error);
        else res(_db);
      });
    });

    await new Promise<void>((res, rej) => {
      db.exec(
        `PRAGMA cipher_compatibility = 4; PRAGMA key = '${"402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497"}';`,
        (error) => {
          if (error) rej(error);
          else res();
        }
      );
    });

    return db;
  }

  async getSong(id: DjmdContent["ID"]) {
    const db = await this.openDB();
    return new Promise<DjmdContent | null>((res, rej) => {
      db.get(`SELECT * FROM djmdContent WHERE ID = '${id}'`, (err, row) => {
        db.close();
        if (err) {
          rej(err);
        } else if (row) {
          const result = DjmdContentSchema.safeParse(row);
          if (result.success) {
            res(result.data);
          } else {
            rej(result.error);
          }
        } else {
          res(null);
        }
      });
    });
  }

  async getSongsList() {
    const db = await this.openDB();
    return new Promise<SongsList>((res, rej) => {
      db.all(`SELECT ID, Title, ImagePath FROM djmdContent`, (err, rows) => {
        db.close();
        if (err) {
          rej(err);
        } else {
          const result = SongsListSchema.safeParse(rows);
          if (result.success) {
            res(result.data);
          } else {
            rej(result.error);
          }
        }
      });
    });
  }
}
