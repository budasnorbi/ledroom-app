import { Injectable, Logger } from "@nestjs/common";
import fs from "fs";
import path from "path";
import type { Rgb } from "../led/led.types";
import { analysisDir, appFileRoots } from "../song-analysis/data-dir";
import type { SongAnalysis } from "../song-analysis/song-analysis.service";
import {
  EFFECT_GUIDE,
  EffectControlsInfo,
  ExampleRegion,
  PLAN_SPEEDS,
  PlanLook,
  PlanOption,
  PlanParam,
  RefineRegion,
  SectionSummary,
  ShowPlan
} from "./show-plan";

/** One song's request to the director. */
export interface DirectRequest {
  title: string;
  sections: SectionSummary[];
  analysis: SongAnalysis | null;
  /** Effects the device has, with their controls; the director only picks among these. */
  controls: Record<string, EffectControlsInfo>;
  /** The song's two colors from its cover art (hex), when it has a colorful one. */
  coverColors?: string[];
  /** Effects the DJ loves: chosen more often, where they fit. */
  favorites?: string[];
  /** Learned from the DJ's edits, per section kind: effects they chose and ones they replaced. */
  learned?: Partial<Record<"calm" | "build" | "drop", { liked: string[]; disliked: string[] }>>;
  /** The DJ's note on what should change (the song was marked for redo). */
  note?: string;
}

/** One region's request for a new look (AI enhance). */
export interface EnhanceRequest {
  title: string;
  analysis: SongAnalysis | null;
  /** What the music under the region is (most of its beats). */
  kind: "calm" | "build" | "drop";
  bars: number;
  energy: number;
  bass: number;
  partEnergy: number[];
  /** Stem levels per 4 bars as digits 0-9, when the song was split (see SectionSummary). */
  stems?: Record<string, string>;
  /** The region's current effect and its neighbours' effects (names). */
  current: string;
  before?: string;
  after?: string;
  controls: Record<string, EffectControlsInfo>;
}

/** One call of the AI refine pass: the whole show, and the regions to redo now. */
export interface RefineRequest {
  title: string;
  analysis: SongAnalysis | null;
  /** The show as it is now (earlier calls' results included), in time order. */
  regions: RefineRegion[];
  /** Indexes of the regions to redo: neighbours, no gap between them. */
  redo: number[];
  /** Regions the DJ made for other songs. */
  examples: ExampleRegion[];
  controls: Record<string, EffectControlsInfo>;
  favorites?: string[];
  learned?: DirectRequest["learned"];
}

/** The refine pass's answer for the redone regions: their lengths, looks and speeds. */
export interface RefineAnswer {
  regions: { beats: number; look: PlanLook; speed: number }[];
  reason: string;
}

/** Shortest region the refine pass may cut (beats). */
const MIN_REFINE_BEATS = 4;
/** Regions the refine pass may answer beyond the ones it redoes (splits). */
const REFINE_EXTRA_REGIONS = 2;

/**
 * Longest wait for one call (ms). The model's server ends requests itself after
 * about 110 s, so a song is asked in several calls that each fit (see direct()).
 */
const CALL_TIMEOUT_MS = 120_000;
/** Sections asked about per call: few enough to think them through within the limit. */
const SECTIONS_PER_CALL = 1;
/** Longest wait for the health check (ms): an unreachable server must not hold up Generate. */
const HEALTH_TIMEOUT_MS = 3_000;
/** How long a health check result is reused (ms). */
const HEALTH_CACHE_MS = 30_000;
/** Colors darker than this (max channel) or this close to white (min channel) are rejected. */
const MIN_BRIGHT = 90;
const MAX_WHITE = 200;
/** The two song colors must be at least this far apart in hue (degrees). */
const MIN_HUE_GAP = 40;
/** Most looks per section, curves per look and points per curve the director may give. */
const MAX_LOOKS = 3;
const MAX_CURVES = 3;
const MAX_POINTS = 6;
/** Slider ranges: custom3 is a 5-bit field on the device. */
const PARAM_MAX: Record<PlanParam, number> = { ix: 255, c1: 255, c2: 255, c3: 31 };
const PLAN_PARAMS: PlanParam[] = ["ix", "c1", "c2", "c3"];
const PLAN_OPTIONS: PlanOption[] = ["o2", "o3"];

/**
 * A setting from the environment or the app's .env file (the main process gets
 * no .env values of its own in this build setup).
 */
function setting(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  // the repo's .env while developing; an installed app reads the one in its app data folder
  for (const root of appFileRoots()) {
    try {
      const line = fs
        .readFileSync(path.join(root, ".env"), "utf8")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith(`${name}=`));
      const value = line?.slice(name.length + 1).replace(/^["']|["']$/g, "");
      if (value) return value;
    } catch {
      // no .env there
    }
  }
  return undefined;
}
const LLM_URL = setting("MAIN_VITE_LLM_URL")?.replace(/\/$/, "");
const LLM_KEY = setting("MAIN_VITE_LLM_KEY");
/** The model thinks before it answers (better looks, slower); MAIN_VITE_LLM_THINK=0 turns it off. */
const THINK = setting("MAIN_VITE_LLM_THINK") !== "0";
const AUTH: Record<string, string> = LLM_KEY ? { Authorization: `Bearer ${LLM_KEY}` } : {};

const RULES = `You design LED light shows for EDM songs on addressable LED strips (vertical and horizontal).
The timing is done for you: sections, beat sync and build-ups are fixed. You choose the looks.
Rules from the DJ:
- Use exactly two colors per song (main and accent), saturated, not black, not white, clearly different hues. They should fit the song's mood, key and title.
- Calm sections: movement without flashing. Quiet ones (low energy) glow and drift; livelier ones move more.
- Drops: hard songs (aggressive) get strobes, gates, lasers; bright songs (happy, party) get bursts, color steps, comets.
- A section gets 1-3 looks that take turns every 8 bars, so no animation plays for too long. In a drop they share the drop's energy (variations of one idea, e.g. gate then laser); in a calm section they drift.
- The second half of a song repeats the first: a section marked "repeatOf" must reuse the looks of that earlier section (same effects, similar settings and curves). Only in a mashup whose parts clearly sound different (other song, other genre: very different energy or bass) choose new looks for it.
- Within a part, keep it interesting: a long calm section can take turns between looks.
- Every song should get its own show. "mostUsedLately" lists the looks you chose most for the DJ's other songs: prefer different ones, unless this song clearly calls for one of them. Use the whole effect list and vary settings and curves too.
- Bump feels like a blink: never use it in calm sections or early in the song.
- "djFavorites" lists effects the DJ loves: use them more often, where they fit the section.
- "djEdits" tells, per section kind, which effects the DJ chose when editing shows (liked: use them more) and which they kept replacing (disliked: avoid them).
- "djNote" is the DJ's note on the last show for this song: what should change. Follow it.
- speed: 1 = normal, 2 = double speed for very energetic parts, 0.5 = half speed for very quiet parts.
When a section has "stemsPer4Bars", it tells what plays in each 4 bars, 0 (silent) to 9 (loud): kick, snare (and claps), hat, bass, other (synths, pads, leads) and vocals. Use it: e.g. follow the vocal with brightness, let the drums drive strobes and gates, keep it soft where only pads and vocals play, and show where the texture changes.
Each look may set the effect's sliders (0-255, Custom 3: 0-31) and checkboxes, using the controls listed for that effect; leave out what should stay at the default.
Each look may also have curves over its region (at: 0 = region start, 1 = region end; v: value; bend -1..1, 0 = straight): "bri" for brightness, or a slider key. Use curves to follow the music, e.g. brightness rising through a section or a slider opening up. There are no speed curves.
Answer with JSON only.`;

const REFINE_RULES = `You design LED light shows for EDM songs on addressable LED strips (vertical and horizontal), together with a DJ.
The DJ started this song's show by hand. "regions" is the show in time order: a region with a "look" is the DJ's choice; "look": null means it is not set yet (a plain solid draft). Each region tells the music under it: kind (intro, calm, build, drop, break, outro), beats, energy and bass (0..1 within the song), and "stemsPer4Bars" when known.
Learn the DJ's style: first from the looks they set in this song, then from "djExamples" (regions the DJ made for other songs, with the music under them). Copy their habits: which effects for which kind and energy, settings, curves, speeds, how long their regions are.
Now redo the regions listed in "redo" (they follow one another). You may change their effects, settings, curves and speeds, and their lengths: split or merge them, as long as together they cover exactly "redoBeats" beats. Cut where the music changes, else on phrase lines (multiples of 16 beats). Keep what the DJ set unless it clearly fights the music or the rest of the show; fill in unset regions in the DJ's style. Repeating parts of the song (later drops, later calm parts) should repeat the looks the DJ chose for the earlier ones.
The song's colors are fixed. Calm parts: movement without flashing. Bump feels like a blink: never in calm parts.
"djFavorites" lists effects the DJ loves; "djEdits" which effects the DJ chose (liked) and kept replacing (disliked) per section kind.
speed: 1 = normal, 2 = double, 0.5 = half.
Each look may set the effect's sliders (0-255, Custom 3: 0-31) and checkboxes, using the controls listed for that effect; leave out what should stay at the default. It may have curves over its region (at: 0 = region start, 1 = region end; v: value; bend -1..1, 0 = straight): "bri" for brightness, or a slider key.
Answer with JSON only.`;

const SONG_RULES = `You design LED light shows for EDM songs on addressable LED strips.
First decide the song's look as a whole. If "coverColors" is given, they are the song's colors from its cover art: answer them as main and accent and plan the show around them. Otherwise choose two colors (main and accent; saturated, not black, not white, clearly different hues, fitting the song's mood, key and title), the drop style (hard: strobes, gates, lasers for aggressive songs; bright: bursts, color steps, comets for happy / party songs) and a short idea for the show. The effects come later.
Answer with JSON only.`;

/**
 * The show director: asks the local LLM (OpenAI-compatible chat API, set as
 * MAIN_VITE_LLM_URL / MAIN_VITE_LLM_KEY in .env) to pick a song's colors and the
 * looks (effects, their settings and curves) of its calm and drop sections. The
 * answer is forced into a JSON schema and checked; the generator keeps all
 * timing (sections, beat sync, build-ups, speeds).
 */
@Injectable()
export class ShowDirectorService {
  private readonly logger = new Logger(ShowDirectorService.name);
  private health: { ok: boolean; at: number } | null = null;
  private readonly history = new LookHistory();

  /** Whether the model is set up and its server answers right now (checked at most every 30 s). */
  async isAvailable(): Promise<boolean> {
    if (!LLM_URL) return false;
    if (this.health && Date.now() - this.health.at < HEALTH_CACHE_MS) return this.health.ok;
    let ok = false;
    try {
      const res = await fetch(`${LLM_URL}/models`, {
        headers: AUTH,
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
      });
      ok = res.ok;
    } catch {
      ok = false;
    }
    this.health = { ok, at: Date.now() };
    return ok;
  }

  /** The plan for a song, or null when the model is unavailable or answered badly. */
  async direct(request: DirectRequest): Promise<ShowPlan | null> {
    if (!(await this.isAvailable())) return null;
    const sections = request.sections.filter((s) => s.kind !== "build");
    const has = (name: string) => name in request.controls;
    // listed in a different order per song: models lean towards what comes first
    const order = shuffled(EFFECT_GUIDE, request.title);
    const calm = order.filter((e) => e.use === "calm" && has(e.name));
    const drop = order.filter((e) => e.use === "drop" && has(e.name));
    if (!sections.length || !calm.length || !drop.length) return null;
    const names = [...new Set([...calm, ...drop].map((e) => e.name))];

    // the second half of a song repeats the first: later drops repeat the first
    // drop, calm sections after it repeat the first calm section (the intro)
    const firstDrop = sections.find((s) => s.kind === "drop");
    const firstCalm = sections.find((s) => s.kind === "calm");
    const repeatOf = (s: SectionSummary): number | undefined => {
      if (s.kind === "drop") return firstDrop && s !== firstDrop ? firstDrop.index : undefined;
      return firstCalm && firstDrop && s.index > firstDrop.index ? firstCalm.index : undefined;
    };
    const describe = (e: (typeof EFFECT_GUIDE)[number]) => {
      const c = request.controls[e.name];
      return {
        name: e.name,
        looks: e.looks,
        sliders: Object.fromEntries(c.sliders.map((s) => [s.key, s.label])),
        checkboxes: Object.fromEntries(c.options.map((o) => [o.key, o.label]))
      };
    };
    const prompt = {
      song: request.title,
      ...(request.coverColors ? { coverColors: request.coverColors } : {}),
      character: characterOf(request.analysis),
      sections: sections.map((s) => ({
        index: s.index,
        kind: s.kind,
        ...(repeatOf(s) !== undefined ? { repeatOf: repeatOf(s) } : {}),
        startBar: s.startBar,
        bars: s.bars,
        energy: round(s.energy),
        bass: round(s.bass),
        breaks: s.breaks,
        ...(s.stems ? { stemsPer4Bars: s.stems } : {}),
        ...(s.kind === "calm" ? { energyPer8Bars: s.partEnergy.map(round) } : {})
      })),
      calmEffects: calm.map(describe),
      dropEffects: drop.map(describe),
      // what the director chose most for the DJ's other songs: to vary the library
      mostUsedLately: this.history.mostUsed(),
      ...(request.favorites?.some(has) ? { djFavorites: request.favorites.filter(has) } : {}),
      ...(djEdits(request.learned, has) ?? {}),
      ...(request.note ? { djNote: request.note } : {})
    };

    const look = lookSchema(names);
    const songSchema = {
      type: "object",
      properties: {
        reason: { type: "string", maxLength: 300 },
        style: { type: "string", enum: ["hard", "bright"] },
        main: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        accent: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" }
      },
      required: ["reason", "style", "main", "accent"],
      additionalProperties: false
    };
    const sectionsSchema = (batch: SectionSummary[]) => ({
      type: "object",
      properties: {
        sections: {
          type: "array",
          minItems: batch.length,
          maxItems: batch.length,
          items: {
            type: "object",
            properties: {
              index: { type: "integer", enum: batch.map((s) => s.index) },
              looks: { type: "array", items: look, minItems: 1, maxItems: MAX_LOOKS },
              speed: { type: "number", enum: PLAN_SPEEDS }
            },
            required: ["index", "looks", "speed"],
            additionalProperties: false
          }
        }
      },
      required: ["sections"],
      additionalProperties: false
    });

    // One call per part keeps each well inside the server's request limit (~110 s)
    // while the model thinks: first the song (colors, style), then a few sections
    // at a time, each knowing the song's choices and the looks used so far.
    const started = Date.now();
    const song = (await this.ask(SONG_RULES, prompt, songSchema, THINK, request.title)) as {
      reason?: string;
      style?: string;
      main?: string;
      accent?: string;
    } | null;
    if (!song) return null;
    const planned: unknown[] = [];
    const used: Record<number, string[]> = {};
    for (let i = 0; i < sections.length; i += SECTIONS_PER_CALL) {
      const batch = sections.slice(i, i + SECTIONS_PER_CALL);
      const ask = {
        ...prompt,
        decided: { style: song.style, main: song.main, accent: song.accent, idea: song.reason },
        looksSoFar: used,
        chooseFor: batch.map((s) => s.index)
      };
      const schema = sectionsSchema(batch);
      // thinking can still overrun the limit on a long batch: once more without it
      const answer = ((await this.ask(RULES, ask, schema, THINK, request.title)) ??
        (THINK ? await this.ask(RULES, ask, schema, false, request.title) : null)) as {
        sections?: { index: number; looks?: { effect: string }[] }[];
      } | null;
      for (const s of answer?.sections ?? []) {
        planned.push(s);
        used[s.index] = (s.looks ?? []).map((l) => l.effect);
      }
    }
    this.logger.log(
      `director planned "${request.title}" in ${((Date.now() - started) / 1000).toFixed(0)} s`
    );
    const plan = checkPlan(
      { ...song, sections: planned },
      sections,
      calm.map((e) => e.name),
      drop.map((e) => e.name),
      request.controls
    );
    if (plan) this.history.add(request.title, plan, sections);
    return plan;
  }

  /**
   * A new look for one region (AI enhance on the waveform): its effect, settings
   * and curves, from the music under it and its neighbours. Null when the model
   * is unavailable or answered badly.
   */
  async enhance(
    request: EnhanceRequest
  ): Promise<{ look: PlanLook; speed: number; reason: string } | null> {
    if (!(await this.isAvailable())) return null;
    const has = (name: string) => name in request.controls;
    const forKind = (use: "calm" | "drop") =>
      EFFECT_GUIDE.filter((e) => e.use === use && has(e.name));
    // a build may take either kind of look
    const guide =
      request.kind === "build"
        ? [...forKind("calm"), ...forKind("drop")]
        : forKind(request.kind === "drop" ? "drop" : "calm");
    const names = [...new Set(guide.map((e) => e.name))];
    if (!names.length) return null;

    const prompt = {
      song: request.title,
      character: characterOf(request.analysis),
      region: {
        kind: request.kind,
        bars: request.bars,
        energy: round(request.energy),
        bass: round(request.bass),
        energyPer8Bars: request.partEnergy.map(round),
        ...(request.stems ? { stemsPer4Bars: request.stems } : {})
      },
      currentLook: request.current,
      regionBefore: request.before,
      regionAfter: request.after,
      effects: guide.map((e) => ({
        name: e.name,
        looks: e.looks,
        sliders: Object.fromEntries(request.controls[e.name].sliders.map((s) => [s.key, s.label])),
        checkboxes: Object.fromEntries(
          request.controls[e.name].options.map((o) => [o.key, o.label])
        )
      }))
    };
    const schema = {
      type: "object",
      properties: {
        reason: { type: "string", maxLength: 200 },
        look: lookSchema(names),
        speed: { type: "number", enum: PLAN_SPEEDS }
      },
      required: ["reason", "look", "speed"],
      additionalProperties: false
    };
    const system = `${RULES}
Now design the look of ONE region of the song (the DJ asked for a better one). Its colors stay; you choose the effect, its settings and curves, and the speed. Make it fit the music under the region and flow with the regions before and after it.`;
    const answer = ((await this.ask(system, prompt, schema, THINK, request.title)) ??
      (THINK ? await this.ask(system, prompt, schema, false, request.title) : null)) as {
      reason?: string;
      look?: Partial<PlanLook>;
      speed?: number;
    } | null;
    const look = checkLook(answer?.look, names, request.controls);
    if (!answer || !look) return null;
    return {
      look,
      speed: PLAN_SPEEDS.includes(answer.speed ?? 1) ? (answer.speed ?? 1) : 1,
      reason: (answer.reason ?? "").slice(0, 200)
    };
  }

  /**
   * AI refine, one call: new lengths and looks for the regions in `redo`, learned
   * from the looks the DJ set in this show and in other songs' (examples). Null
   * when the model is unavailable or answered badly.
   */
  async refine(request: RefineRequest): Promise<RefineAnswer | null> {
    if (!(await this.isAvailable())) return null;
    const redo = request.regions.filter((r) => request.redo.includes(r.index));
    const names = Object.keys(request.controls);
    if (!redo.length || !names.length) return null;
    const redoBeats = redo.reduce((sum, r) => sum + r.beats, 0);
    const has = (name: string) => name in request.controls;
    const describe = (name: string) => {
      const c = request.controls[name];
      return {
        name,
        looks: EFFECT_GUIDE.filter((e) => e.name === name)
          .map((e) => `${e.use}: ${e.looks}`)
          .join("; "),
        sliders: Object.fromEntries(c.sliders.map((s) => [s.key, s.label])),
        checkboxes: Object.fromEntries(c.options.map((o) => [o.key, o.label]))
      };
    };
    const region = (r: RefineRegion | ExampleRegion) => ({
      kind: r.kind,
      beats: r.beats,
      energy: round(r.energy),
      bass: round(r.bass),
      ...("stems" in r && r.stems ? { stemsPer4Bars: r.stems } : {}),
      look: r.look,
      ...(r.look ? { speed: r.speed } : {})
    });
    const prompt = {
      song: request.title,
      character: characterOf(request.analysis),
      regions: request.regions.map((r) => ({ index: r.index, ...region(r) })),
      redo: request.redo,
      redoBeats,
      djExamples: request.examples.map(region),
      effects: names.map(describe),
      ...(request.favorites?.some(has) ? { djFavorites: request.favorites.filter(has) } : {}),
      ...(djEdits(request.learned, has) ?? {})
    };
    const schema = {
      type: "object",
      properties: {
        reason: { type: "string", maxLength: 200 },
        regions: {
          type: "array",
          minItems: 1,
          maxItems: redo.length + REFINE_EXTRA_REGIONS,
          items: {
            type: "object",
            properties: {
              beats: { type: "integer", minimum: MIN_REFINE_BEATS, maximum: redoBeats },
              look: lookSchema(names),
              speed: { type: "number", enum: PLAN_SPEEDS }
            },
            required: ["beats", "look", "speed"],
            additionalProperties: false
          }
        }
      },
      required: ["reason", "regions"],
      additionalProperties: false
    };
    for (const think of THINK ? [true, false] : [false]) {
      const answer = checkRefine(
        await this.ask(REFINE_RULES, prompt, schema, think, request.title),
        redoBeats,
        redo.length + REFINE_EXTRA_REGIONS,
        names,
        request.controls
      );
      if (answer) return answer;
    }
    return null;
  }

  /**
   * One chat completion forced into `schema`, streamed; the parsed answer, or
   * null when the server fails (logged) or the answer is no JSON.
   */
  private async ask(
    system: string,
    user: object,
    schema: object,
    think: boolean,
    title: string
  ): Promise<unknown> {
    const started = Date.now();
    try {
      const res = await fetch(`${LLM_URL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...AUTH },
        body: JSON.stringify({
          model: await this.modelId(),
          messages: [
            { role: "system", content: system },
            { role: "user", content: JSON.stringify(user) }
          ],
          // varied looks across 1000 songs; the JSON schema keeps answers valid
          temperature: 0.8,
          max_tokens: 8000,
          chat_template_kwargs: { enable_thinking: think },
          stream: true,
          response_format: {
            type: "json_schema",
            json_schema: { name: "light_show", strict: true, schema }
          }
        }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const answer = JSON.parse(await streamedContent(res.body)) as unknown;
      this.logger.debug(
        `director call for "${title}" (thinking ${think ? "on" : "off"}): ${((Date.now() - started) / 1000).toFixed(0)} s`
      );
      return answer;
    } catch (error) {
      this.logger.warn(
        `director call for "${title}" (thinking ${think ? "on" : "off"}) failed after ${((Date.now() - started) / 1000).toFixed(0)} s: ${(error as Error).message}`
      );
      // a server that stopped answering is checked again before the next song
      this.health = null;
      return null;
    }
  }

  /** The served model's id (the first one listed), cached. */
  private model: string | null = null;
  private async modelId(): Promise<string> {
    if (this.model) return this.model;
    const res = await fetch(`${LLM_URL}/models`, {
      headers: AUTH,
      signal: AbortSignal.timeout(10_000)
    });
    const data = (await res.json()) as { data?: { id: string }[] };
    this.model = data.data?.[0]?.id ?? "default";
    return this.model;
  }
}

/** The answer text of a streamed chat completion (server-sent events). */
async function streamedContent(body: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.trim();
      if (!data.startsWith("data:") || data === "data: [DONE]") continue;
      const event = JSON.parse(data.slice(5)) as { choices?: { delta?: { content?: string } }[] };
      content += event.choices?.[0]?.delta?.content ?? "";
    }
  }
  return content;
}

const round = (v: number) => Math.round(v * 100) / 100;

/** The learned taste for the prompt (only effects the device has, only kinds with any), or null. */
function djEdits(
  learned: DirectRequest["learned"],
  has: (name: string) => boolean
): { djEdits: Record<string, { liked: string[]; disliked: string[] }> } | null {
  const out: Record<string, { liked: string[]; disliked: string[] }> = {};
  for (const [kind, taste] of Object.entries(learned ?? {})) {
    const liked = taste.liked.filter(has);
    const disliked = taste.disliked.filter(has);
    if (liked.length || disliked.length) out[kind] = { liked, disliked };
  }
  return Object.keys(out).length ? { djEdits: out } : null;
}

/** `items` in an order of their own per `seed` (the same seed, the same order). */
export function shuffled<T>(items: T[], seed: string): T[] {
  let a = 0;
  for (let i = 0; i < seed.length; i++) a = (Math.imul(a, 31) + seed.charCodeAt(i)) | 0;
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Songs remembered for the variety hint. */
const HISTORY_SONGS = 40;
/** Looks named per kind in the variety hint. */
const HISTORY_TOP = 6;

/**
 * The looks the director chose for the last songs (analysis-import/director-history.json,
 * or LEDROOM_DIRECTOR_HISTORY),
 * so the next song can be told what was used most and vary the library.
 */
export class LookHistory {
  private songs: { title: string; calm: string[]; drop: string[] }[] = [];

  constructor(
    private readonly file = process.env.LEDROOM_DIRECTOR_HISTORY ??
      path.join(analysisDir(), "director-history.json")
  ) {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      // a damaged file (not a list of songs) counts as none
      this.songs = Array.isArray(saved)
        ? saved.filter(
            (s): s is LookHistory["songs"][number] =>
              typeof s?.title === "string" && Array.isArray(s.calm) && Array.isArray(s.drop)
          )
        : [];
    } catch {
      this.songs = [];
    }
  }

  /** The most used calm and drop effects lately, with how many songs used them. */
  mostUsed(): { calm: Record<string, number>; drop: Record<string, number> } {
    const top = (pick: (s: LookHistory["songs"][number]) => string[]) => {
      const counts = new Map<string, number>();
      for (const song of this.songs) {
        for (const name of new Set(pick(song))) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).slice(0, HISTORY_TOP));
    };
    return { calm: top((s) => s.calm), drop: top((s) => s.drop) };
  }

  /** Remember a song's looks (a song directed again replaces its entry). */
  add(title: string, plan: ShowPlan, sections: SectionSummary[]): void {
    const kind = new Map(sections.map((s) => [s.index, s.kind]));
    const of = (k: string) =>
      plan.sections
        .filter((s) => kind.get(s.index) === k)
        .flatMap((s) => s.looks.map((l) => l.effect));
    this.songs = [
      ...this.songs.filter((s) => s.title !== title),
      { title, calm: of("calm"), drop: of("drop") }
    ].slice(-HISTORY_SONGS);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.songs));
    } catch {
      // the hint is optional: a read-only folder only loses it
    }
  }
}

/** The song's character for the prompt (AudioMuse-AI export), or null. */
function characterOf(analysis: SongAnalysis | null) {
  return (
    analysis && {
      moods: analysis.moods,
      key: analysis.key && `${analysis.key} ${analysis.scale ?? ""}`.trim(),
      // percentiles within the DJ's library: 0 = least, 1 = most
      ranks: { energy: analysis.energyRank, ...analysis.featureRanks }
    }
  );
}

const slider = (max: number) => ({ type: "integer", minimum: 0, maximum: max });

/** JSON schema of one look: an effect of `names` with its settings and curves. */
function lookSchema(names: string[]) {
  return {
    type: "object",
    properties: {
      effect: { type: "string", enum: names },
      params: {
        type: "object",
        properties: Object.fromEntries(PLAN_PARAMS.map((p) => [p, slider(PARAM_MAX[p])])),
        additionalProperties: false
      },
      options: {
        type: "object",
        properties: Object.fromEntries(PLAN_OPTIONS.map((o) => [o, { type: "boolean" }])),
        additionalProperties: false
      },
      curves: {
        type: "array",
        maxItems: MAX_CURVES,
        items: {
          type: "object",
          properties: {
            param: { type: "string", enum: ["bri", ...PLAN_PARAMS] },
            points: {
              type: "array",
              minItems: 2,
              maxItems: MAX_POINTS,
              items: {
                type: "object",
                properties: {
                  at: { type: "number", minimum: 0, maximum: 1 },
                  v: slider(255),
                  bend: { type: "number", minimum: -1, maximum: 1 }
                },
                required: ["at", "v", "bend"],
                additionalProperties: false
              }
            }
          },
          required: ["param", "points"],
          additionalProperties: false
        }
      }
    },
    required: ["effect", "params", "options", "curves"],
    additionalProperties: false
  };
}

const hexToRgb = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16)
];

function hueOf([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/** A plain object (the model's JSON may hold anything where an object belongs). */
const isObject = <T>(v: T): v is T & object =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A usable song color: not dark, not (near) white. */
const usable = (c: Rgb) => Math.max(...c) >= MIN_BRIGHT && Math.min(...c) <= MAX_WHITE;

const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Number.isFinite(v) ? v : min));

/**
 * A look as the generator may use it: only settings the effect has (by its
 * controls), values clamped to their range, curves sorted with at least two
 * points; null for an effect that doesn't fit the section.
 */
function checkLook(
  raw: Partial<PlanLook> | undefined,
  allowed: string[],
  controls: Record<string, EffectControlsInfo>
): PlanLook | null {
  if (!isObject(raw) || typeof raw.effect !== "string" || !allowed.includes(raw.effect))
    return null;
  const c = controls[raw.effect];
  const sliders = new Set(c?.sliders.map((s) => s.key) ?? []);
  const options = new Set(c?.options.map((o) => o.key) ?? []);
  const params: PlanLook["params"] = {};
  for (const [k, v] of Object.entries(isObject(raw.params) ? raw.params : {})) {
    const key = k as PlanParam;
    if (sliders.has(key) && typeof v === "number")
      params[key] = Math.round(clamp(v, 0, PARAM_MAX[key]));
  }
  const opts: PlanLook["options"] = {};
  for (const [k, v] of Object.entries(isObject(raw.options) ? raw.options : {})) {
    const key = k as PlanOption;
    if (options.has(key) && typeof v === "boolean") opts[key] = v;
  }
  const curves: PlanLook["curves"] = [];
  for (const curve of Array.isArray(raw.curves) ? raw.curves : []) {
    if (!isObject(curve) || !Array.isArray(curve.points)) continue;
    const param = curve.param;
    if (param !== "bri" && !sliders.has(param as PlanParam)) continue;
    if (curves.some((x) => x.param === param)) continue;
    const max = param === "bri" ? 255 : PARAM_MAX[param as PlanParam];
    const points = curve.points
      .filter(isObject)
      .map((p) => ({
        at: clamp(p.at, 0, 1),
        v: Math.round(clamp(p.v, 0, max)),
        bend: clamp(p.bend, -1, 1)
      }))
      .sort((a, b) => a.at - b.at);
    if (points.length >= 2) curves.push({ param, points });
  }
  return { effect: raw.effect, params, options: opts, curves };
}

/**
 * The refine pass's answer, or null when it breaks the rules: lengths of at least
 * MIN_REFINE_BEATS that add up to `beats`, at most `maxRegions` regions, every
 * look usable (see checkLook), speeds from PLAN_SPEEDS (else normal).
 */
export function checkRefine(
  answer: unknown,
  beats: number,
  maxRegions: number,
  allowed: string[],
  controls: Record<string, EffectControlsInfo>
): RefineAnswer | null {
  const a = answer as { reason?: unknown; regions?: unknown };
  if (!isObject(a) || !Array.isArray(a.regions)) return null;
  if (!a.regions.length || a.regions.length > maxRegions) return null;
  const regions: RefineAnswer["regions"] = [];
  for (const raw of a.regions as { beats?: unknown; look?: Partial<PlanLook>; speed?: unknown }[]) {
    if (!isObject(raw) || typeof raw.beats !== "number") return null;
    const length = Math.round(raw.beats);
    const look = checkLook(raw.look, allowed, controls);
    if (length < MIN_REFINE_BEATS || !look) return null;
    const speed = typeof raw.speed === "number" && PLAN_SPEEDS.includes(raw.speed) ? raw.speed : 1;
    regions.push({ beats: length, look, speed });
  }
  if (regions.reduce((sum, r) => sum + r.beats, 0) !== beats) return null;
  return { regions, reason: typeof a.reason === "string" ? a.reason.slice(0, 200) : "" };
}

/**
 * The model's answer as a plan, or null when it breaks the rules. Looks are kept
 * only where their kind fits (calm looks in calm sections, drop looks in
 * drops); colors must be usable and apart, else the generator picks them.
 */
export function checkPlan(
  answer: unknown,
  sections: SectionSummary[],
  calmEffects: string[],
  dropEffects: string[],
  controls: Record<string, EffectControlsInfo>
): ShowPlan | null {
  const a = answer as {
    reason?: string;
    style?: string;
    main?: string;
    accent?: string;
    sections?: { index: number; looks?: Partial<PlanLook>[]; speed: number }[];
  };
  if (!isObject(a) || !Array.isArray(a.sections)) return null;
  if (typeof a.main !== "string" || typeof a.accent !== "string") return null;
  const main = hexToRgb(a.main);
  const accent = hexToRgb(a.accent);
  const gap = Math.abs(hueOf(main) - hueOf(accent));
  const colorsOk = usable(main) && usable(accent) && Math.min(gap, 360 - gap) >= MIN_HUE_GAP;

  const kinds = new Map(sections.map((s) => [s.index, s.kind]));
  const planned = a.sections
    .filter((s) => isObject(s) && kinds.has(s.index))
    .map((s) => {
      const allowed = kinds.get(s.index) === "calm" ? calmEffects : dropEffects;
      return {
        index: s.index,
        looks: (Array.isArray(s.looks) ? s.looks : [])
          .map((l) => checkLook(l, allowed, controls))
          .filter((l): l is PlanLook => l !== null)
          .slice(0, MAX_LOOKS),
        speed: PLAN_SPEEDS.includes(s.speed) ? s.speed : 1
      };
    })
    .filter((s) => s.looks.length > 0);
  if (!planned.length) return null;
  return {
    colors: colorsOk ? [main, accent] : null,
    hard: a.style === "hard",
    sections: planned,
    reason: typeof a.reason === "string" ? a.reason.slice(0, 300) : ""
  };
}
