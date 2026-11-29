/**
 * A fake WLED device for the end-to-end tests: answers the JSON API like WLED
 * (effect list, segments, palettes) and records every state command LEDroom
 * sends, so tests can check what would reach the strip. No WebSocket and no UDP
 * stream: LEDroom then sends its commands over HTTP, which this records.
 */
import fs from "fs";
import http from "http";
import type { AddressInfo } from "net";
import path from "path";

/** festival_fx's effect metadata, read from the WLED repo in firmware/ when it's there. */
const FESTIVAL_FX = path.resolve(
  __dirname,
  "../../firmware/WLED/usermods/festival_fx/festival_fx.cpp"
);

function festivalEffects(): { names: string[]; fxdata: string[] } {
  try {
    const source = fs.readFileSync(FESTIVAL_FX, "utf8");
    const entries = [...source.matchAll(/PROGMEM = "((?:Fest|Beat) [^@"]+)@?([^"]*)"/g)];
    return { names: entries.map((m) => m[1]), fxdata: entries.map((m) => m[2]) };
  } catch {
    return {
      names: ["Fest Strobe", "Fest Gate", "Fest Laser", "Fest Comet"],
      fxdata: ["", "", "", ""]
    };
  }
}

export interface FakeWled {
  /** "127.0.0.1:port": the device's host for LEDroom. */
  host: string;
  /** Every JSON state command received (POST /json/state bodies). */
  commands: Record<string, unknown>[];
  effects: string[];
  close: () => Promise<void>;
}

export async function startFakeWled(): Promise<FakeWled> {
  const fest = festivalEffects();
  const effects = ["Solid", "Blink", "Breathe", ...fest.names];
  const fxdata = ["", "", "", ...fest.fxdata];
  const palettes = [
    "Default",
    "* Random Cycle",
    "* Color 1",
    "* Colors 1&2",
    "* Color Gradient",
    "* Colors Only",
    "Party",
    "Cloud",
    "Lava",
    "Ocean",
    "Forest",
    "Rainbow"
  ];
  const commands: Record<string, unknown>[] = [];
  const state = { on: true, bri: 128, seg: [{ id: 0, start: 0, stop: 144, n: "" }] };
  const info = {
    name: "Fake strip",
    ver: "17.0.0-test",
    mac: "aa00bb11cc22",
    leds: { count: 144, maxseg: 32 }
  };

  const server = http.createServer((req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", "http://fake");
    if (req.method === "POST" && url.pathname === "/json/state") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          commands.push(JSON.parse(body) as Record<string, unknown>);
        } catch {
          commands.push({ raw: body });
        }
        json({ success: true });
      });
      return;
    }
    switch (url.pathname) {
      case "/json/eff":
        return json(effects);
      case "/json/fxdata":
        return json(fxdata);
      case "/json/pal":
        return json(palettes);
      case "/json/palx":
        return json({ m: 0, p: { "5": ["c1", "c2", "c3"] } });
      case "/json/si":
      case "/json":
        return json({ state, info });
      case "/json/info":
        return json(info);
      case "/json/state":
        return json(state);
      case "/json/cfg":
        return json({ hw: { led: { fps: 42 } } });
      default:
        res.writeHead(404);
        res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    host: `127.0.0.1:${port}`,
    commands,
    effects,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}
