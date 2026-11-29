import type { Region as LedRegion, WledCatalog } from "@backend/nest/features/led/led.types";
import type { ShowPlan } from "@backend/nest/features/show-director/show-plan";
import type { SongAnalysis } from "@backend/nest/features/song-analysis/song-analysis.service";
import { clockControls } from "./ai-enhance";
import { coverColors } from "./cover-colors";
import { learnedTaste } from "./learned-taste";
import { describeSections, generateShow } from "./show-generator";
import type { SongStructure } from "./song-structure";
import type { trpc } from "./trpc";
import { rgbToHex } from "./wled-fxdata";

type TrpcUtils = ReturnType<typeof trpc.useUtils>;

export interface MakeShowInput {
  songId: string;
  song: {
    Title?: string | null;
    Length?: number | null;
    beatGrid: { beats: { offsetMs: number; beatWithinBar: number }[] };
    encoderDelayMs: number;
  };
  structure: SongStructure;
  catalog: Pick<WledCatalog, "effects" | "fxdata" | "palettes">;
  deviceId: string;
  durationMs: number;
  bpm: number;
  analysis: SongAnalysis | null;
  utils: TrpcUtils;
  /** Ask the local AI for the colors and looks when it is up (slow: minutes a song). */
  useAi: boolean;
  /** Called while the AI thinks (true) and when it is done (false). */
  onThinking?: (thinking: boolean) => void;
  /** True when the result is no longer wanted (another song was opened meanwhile). */
  cancelled?: () => boolean;
}

export interface MadeShow {
  regions: LedRegion[];
  /** Who chose the looks, for the user. */
  source: string;
  /** The AI's short idea for the show, when it directed it. */
  reason?: string;
}

/**
 * A generated show for a song: its colors (the user's, else the cover's), the
 * user's favorite and banned effects, and with `useAi` the local AI's looks;
 * the rules take over when the AI is down or answers badly. Null when cancelled.
 */
export async function makeShow(input: MakeShowInput): Promise<MadeShow | null> {
  const { songId, song, structure, catalog, utils } = input;
  const beatMs = song.beatGrid.beats.map((b) => b.offsetMs - song.encoderDelayMs);

  // the colors the user picked for the song, else its cover art's, when colorful
  const settings = await utils.songSettings.fetch({ songId }).catch(() => null);
  const songPalette = settings?.palette ?? null;
  const cover = await coverColors(
    utils.getSongsList.getData()?.find((s) => s.ID === songId)?.ImagePath
  );
  // the user's favorite and banned effects
  const taste = await utils.effectTaste.fetch().catch(() => null);
  const banned = new Set(taste?.bans ?? []);
  // what the user's edits taught, and their note when the song was marked for redo
  const learned = learnedTaste(await utils.editStats.fetch().catch(() => null));
  const note = settings?.review === "redo" ? settings.note || undefined : undefined;

  let plan: ShowPlan | null = null;
  // AI down or unreachable: the offline generator, without waiting for it
  const aiUp =
    input.useAi &&
    (await utils.showDirectorAvailable.fetch(undefined, { staleTime: 0 }).catch(() => false));
  if (aiUp) {
    input.onThinking?.(true);
    try {
      plan = await utils.client.directShow.mutate({
        title: song.Title ?? "",
        lengthS: song.Length ?? 0,
        // banned effects are not offered to the AI at all
        controls: Object.fromEntries(
          Object.entries(clockControls(catalog.effects, catalog.fxdata)).filter(
            ([name]) => !banned.has(name)
          )
        ),
        favorites: taste?.favorites,
        learned,
        note,
        coverColors: (songPalette ?? cover)?.map(rgbToHex),
        sections: describeSections(structure, beatMs.length)
      });
    } catch {
      plan = null;
    } finally {
      input.onThinking?.(false);
    }
  }
  if (input.cancelled?.()) return null;

  const regions = generateShow({
    songId,
    deviceId: input.deviceId,
    durationMs: input.durationMs,
    bpm: input.bpm,
    structure,
    beatMs,
    firstBar: Math.max(
      0,
      song.beatGrid.beats.findIndex((b) => b.beatWithinBar === 1)
    ),
    effects: catalog.effects,
    fxdata: catalog.fxdata,
    palettes: catalog.palettes,
    analysis: input.analysis,
    plan,
    coverColors: cover,
    songPalette,
    taste,
    learned
  });
  const source = plan
    ? "AI looks"
    : !input.useAi
      ? "rules"
      : aiUp
        ? "rules (AI answer unusable)"
        : "rules (AI offline)";
  return { regions, source, reason: plan?.reason || undefined };
}
