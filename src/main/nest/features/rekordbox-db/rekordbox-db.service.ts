import { Injectable } from "@nestjs/common";
import { TRPCError } from "@trpc/server";
import { getAppDataPath } from "appdata-path";
import fs from "fs";
import path from "path";
import { RekordboxAnalysisService } from "../rekordbox-analysis-parser/rekordbox-analysis.service";
import { RekordboxRepository } from "./rekordbox-db.repository";
import { DjmdContent } from "./table.types";

const getEncoderDelayMs = (mp3: Buffer, content: DjmdContent): number => {
  // No encoder delay for lossless formats
  if (content.FileType === 4 || content.FileType === 5) return 0;

  // Use sample rate from DB instead of parsing frame header
  const sampleRate = content.SampleRate ?? 44100;

  // Check for Info/Xing frame
  const id3size =
    ((mp3[6] & 0x7f) << 21) | ((mp3[7] & 0x7f) << 14) | ((mp3[8] & 0x7f) << 7) | (mp3[9] & 0x7f);
  const audioStart = id3size + 10;
  const xingOffset = audioStart + 4 + 32;
  const tag = mp3.slice(xingOffset, xingOffset + 4).toString("ascii");
  const hasInfoFrame = tag === "Info" || tag === "Xing";

  const infoFrameSamples = hasInfoFrame ? 1152 : 0;
  const encoderDelaySamples = 576;

  return ((infoFrameSamples + encoderDelaySamples) / sampleRate) * 1000;
};

@Injectable()
export class RekordboxDBService {
  constructor(private rekordboxRepository: RekordboxRepository) {}

  async getSongDetails(id: DjmdContent["ID"]) {
    try {
      const song = await this.rekordboxRepository.getSong(id);

      if (!song) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
      }

      if (!song.AnalysisDataPath) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Not analyzed" });
      }

      const songAudio = fs.readFileSync(song.FolderPath);

      if (!songAudio) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Audio not found" });
      }

      // BEAT GRID

      const beatGridDataPath = path.join(
        getAppDataPath(),
        "Pioneer",
        "rekordbox",
        "share",
        song.AnalysisDataPath
      );

      const beatGridFile = fs.readFileSync(beatGridDataPath);

      if (!beatGridFile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Beat grid not found" });
      }

      const beatGrid = RekordboxAnalysisService.datParser(beatGridFile);

      if (!beatGrid) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      }

      const encoderDelayMs = getEncoderDelayMs(songAudio, song);

      // PHRASES
      const phraseDataPath = path.join(
        getAppDataPath(),
        "Pioneer",
        "rekordbox",
        "share",
        ...song.AnalysisDataPath.split("/").map((value, index, array) => {
          if (index === array.length - 1) {
            return "ANLZ0000.EXT";
          }

          return value;
        })
      );

      return {
        ...song,
        url: `audio:///${song.FolderPath.replace(/\\/g, "/")}`,
        beatGrid,
        encoderDelayMs,
        phrases: RekordboxAnalysisService.extParser(fs.readFileSync(phraseDataPath))
      };
    } catch (error) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    }
  }

  async getSongsList() {
    try {
      return (await this.rekordboxRepository.getSongsList()).map((song) => {
        let imageData: string | null = null;
        if (song.ImagePath) {
          const imagePath = path.join(
            getAppDataPath(),
            "Pioneer",
            "rekordbox",
            "share",
            song.ImagePath
          );
          if (fs.existsSync(imagePath)) {
            const ext = path.extname(song.ImagePath).slice(1).toLowerCase();
            const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
            imageData = `data:${mime};base64,${fs.readFileSync(imagePath).toString("base64")}`;
          }
        }
        return { ...song, ImagePath: imageData };
      });
    } catch {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    }
  }
}
