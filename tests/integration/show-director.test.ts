import fs from "fs";
import http from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The show director against a fake local LLM (OpenAI-compatible, streamed answers):
 * health check, one call for the song and one per section, the prompt it sends
 * (favorites, only the offered effects), and the plan it makes of the answers.
 */
interface Call {
  system: string;
  user: Record<string, unknown>;
  schema: { properties: Record<string, unknown> };
  think: boolean;
}

const calls: Call[] = [];
let server: http.Server;
let dir: string;
/** Answer the next calls with broken output (the director must give up cleanly). */
let broken = false;

/** A streamed chat completion (server-sent events) of `content`, in small pieces. */
function stream(res: http.ServerResponse, content: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (let i = 0; i < content.length; i += 7) {
    const delta = { choices: [{ delta: { content: content.slice(i, i + 7) } }] };
    res.write(`data: ${JSON.stringify(delta)}\n\n`);
  }
  res.end("data: [DONE]\n\n");
}

/** The fake model's answer: a song look, or the first offered effect of the right kind per section. */
function answer(call: Call): unknown {
  if ("main" in call.schema.properties)
    return { reason: "test", style: "hard", main: "#ff0000", accent: "#00aaff" };
  const first = (list: string) => (call.user[list] as { name: string }[])[0].name;
  const kindOf = (index: number) =>
    (call.user.sections as { index: number; kind: string }[]).find((s) => s.index === index)!.kind;
  return {
    sections: (call.user.chooseFor as number[]).map((index) => ({
      index,
      looks: [
        {
          effect: first(kindOf(index) === "drop" ? "dropEffects" : "calmEffects"),
          params: {},
          options: {},
          curves: []
        }
      ],
      speed: 1
    }))
  };
}

const controls = (names: string[]) =>
  Object.fromEntries(names.map((n) => [n, { sliders: [], options: [] }]));

const section = (index: number, kind: "calm" | "drop") => ({
  index,
  kind,
  startBar: 1 + index * 16,
  bars: 16,
  energy: kind === "drop" ? 0.9 : 0.3,
  bass: kind === "drop" ? 0.9 : 0.3,
  breaks: 0,
  partEnergy: [0.5, 0.5]
});

type Director =
  import("@backend/nest/features/show-director/show-director.service").ShowDirectorService;
let director: Director;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "fake-model" }] }));
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const request = JSON.parse(body);
      const call: Call = {
        system: request.messages[0].content,
        user: JSON.parse(request.messages[1].content),
        schema: request.response_format.json_schema.schema,
        think: request.chat_template_kwargs.enable_thinking
      };
      calls.push(call);
      stream(res, broken ? "{not json" : JSON.stringify(answer(call)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-director-"));
  process.env.MAIN_VITE_LLM_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.LEDROOM_DIRECTOR_HISTORY = path.join(dir, "history.json");
  const { ShowDirectorService } = await import(
    "@backend/nest/features/show-director/show-director.service"
  );
  director = new ShowDirectorService();
});

afterAll(async () => {
  delete process.env.MAIN_VITE_LLM_URL;
  delete process.env.LEDROOM_DIRECTOR_HISTORY;
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("show director with a local LLM", () => {
  const request = {
    title: "Test Song",
    analysis: null,
    sections: [section(0, "calm"), section(1, "drop"), section(2, "calm")],
    controls: controls(["Beat Breathe", "Fest Twinkle", "Fest Laser", "Fest Gate"]),
    favorites: ["Fest Laser", "Fest Unknown"]
  };

  it("is available when the server answers", async () => {
    expect(await director.isAvailable()).toBe(true);
  });

  it("asks for the song, then each section, and plans from the answers", async () => {
    calls.length = 0;
    const plan = await director.direct(request);
    expect(calls).toHaveLength(1 + request.sections.length);
    expect("main" in calls[0].schema.properties).toBe(true);
    expect(calls.slice(1).map((c) => c.user.chooseFor)).toEqual([[0], [1], [2]]);
    // later calls know the song's colors and the looks chosen so far
    expect(calls[2].user.decided).toMatchObject({ main: "#ff0000", accent: "#00aaff" });
    expect(calls[2].user.looksSoFar).toHaveProperty("0");
    expect(plan).not.toBeNull();
    expect(plan!.hard).toBe(true);
    expect(plan!.sections.map((s) => s.index)).toEqual([0, 1, 2]);
  });

  it("tells the model the DJ's favorites it can use, and offers only the device's effects", async () => {
    calls.length = 0;
    await director.direct(request);
    expect(calls[0].user.djFavorites).toEqual(["Fest Laser"]);
    expect(calls[0].system + calls[1].system).toContain("djFavorites");
    const offered = [
      ...(calls[1].user.calmEffects as { name: string }[]),
      ...(calls[1].user.dropEffects as { name: string }[])
    ].map((e) => e.name);
    expect(offered.every((n) => n in request.controls)).toBe(true);
  });

  it("passes on what it learned from the DJ's edits and the DJ's redo note", async () => {
    calls.length = 0;
    await director.direct({
      ...request,
      learned: {
        drop: { liked: ["Fest Gate", "Fest Nope"], disliked: [] },
        calm: { liked: [], disliked: [] }
      },
      note: "less strobe in the drop"
    });
    expect(calls[0].user.djEdits).toEqual({ drop: { liked: ["Fest Gate"], disliked: [] } });
    expect(calls[0].user.djNote).toBe("less strobe in the drop");
    expect(calls[0].system + calls[1].system).toContain("djNote");
  });

  it("remembers the looks it chose, to vary the next songs", async () => {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "history.json"), "utf8"));
    expect(saved.length).toBeGreaterThan(0);
  });

  it("gives up cleanly on broken answers", async () => {
    broken = true;
    try {
      expect(await director.direct(request)).toBeNull();
    } finally {
      broken = false;
    }
  });
});
