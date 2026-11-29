import { SongAnalysisService } from "@backend/nest/features/song-analysis/song-analysis.service";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";

const CSV = `item_id,title,author,tempo,key,scale,mood_vector,energy,other_features,file_path,duration
a,Brace for Impact (Extended Mix),Hardwell,144.2,E,minor,"electronic:0.617,electro:0.537",0.79,"danceable:0.71,aggressive:0.67,happy:0.63,party:0.66,relaxed:0.51,sad:0.53",,261.3
b,Soft Song,X,120,C,major,"ambient:0.6",0.68,"danceable:0.60,aggressive:0.50,happy:0.70,party:0.60,relaxed:0.60,sad:0.50",,200
c,Soft Song,X,120,C,major,"ambient:0.6",0.70,"danceable:0.60,aggressive:0.55,happy:0.70,party:0.60,relaxed:0.60,sad:0.50",,320
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-"));
const file = path.join(dir, "score.csv");
fs.writeFileSync(file, CSV);
process.env.LEDROOM_SCORE_CSV = file;
const service = new SongAnalysisService();
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("SongAnalysisService", () => {
  it("matches by title (case, punctuation) and length", () => {
    const a = service.find("brace for impact - extended mix", 262);
    expect(a?.key).toBe("E");
    expect(a?.moods).toEqual(["electronic", "electro"]);
    expect(a?.energyRank).toBe(1);
    expect(a?.featureRanks.aggressive).toBe(1);
  });

  it("tells versions of a song apart by length", () => {
    expect(service.find("Soft Song", 321)?.energyRank).toBe(0.5);
    expect(service.find("Soft Song", 200)?.energyRank).toBe(0);
    expect(service.find("Soft Song", 260)).toBeNull();
  });

  it("finds nothing for unknown songs", () => {
    expect(service.find("Unknown", 200)).toBeNull();
  });
});
