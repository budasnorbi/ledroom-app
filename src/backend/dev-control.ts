import http from "node:http";

/** Port of the development control (127.0.0.1 only). */
export const DEV_CONTROL_PORT = 47811;
/** How long the window gets to answer. */
const ANSWER_TIMEOUT_MS = 3000;

/** A command for the editor window (see types.d.ts onDevCommand). */
export type DevCommand =
  | { name: "loop"; regionId: string | null }
  | { name: "seek"; ms: number; play: boolean }
  | { name: "reload" };

const USAGE = [
  "POST /loop?region=<id>        loop a region (as the L key)",
  "POST /loop                    stop the loop",
  "POST /seek?ms=<song ms>       go there and hold still (the strip shows that moment)",
  "POST /seek?ms=<song ms>&play=1  go there and play on",
  "POST /reload                  reload the editor window (picks up new frontend code)"
].join("\n");

/** The command a request asks for, or null (then the usage is the reply). */
export function parseDevCommand(method: string | undefined, url: URL): DevCommand | null {
  if (method !== "POST") return null;
  if (url.pathname === "/loop")
    return { name: "loop", regionId: url.searchParams.get("region") || null };
  if (url.pathname === "/reload") return { name: "reload" };
  if (url.pathname === "/seek") {
    const raw = url.searchParams.get("ms");
    const ms = Number(raw);
    // Number(null) and Number("") are 0: a missing time must not jump to the start
    if (!raw || !Number.isFinite(ms) || ms < 0) return null;
    return { name: "seek", ms, play: url.searchParams.get("play") === "1" };
  }
  return null;
}

/**
 * Development builds only: a local HTTP control so Claude can drive the editor
 * while it measures the strips (loop a region, go to an exact moment and hold it
 * for a look or a photo), without someone at the keyboard. `send` passes the
 * command to the window and resolves with its answer, which is the reply.
 */
export function startDevControl(send: (command: DevCommand) => Promise<string>): http.Server {
  const server = http.createServer((req, res) => {
    // null for an address that is none ("//"), which new URL would throw on
    const url = URL.parse(req.url ?? "/", "http://localhost");
    const command = url && parseDevCommand(req.method, url);
    if (!command) {
      res.writeHead(404, { "content-type": "text/plain" }).end(`${USAGE}\n`);
      return;
    }
    const timeout = new Promise<string>((resolve) =>
      setTimeout(
        () => resolve("no answer from the window (open the editor, or reload it)"),
        ANSWER_TIMEOUT_MS
      )
    );
    void Promise.race([send(command), timeout]).then((answer) =>
      res.writeHead(200, { "content-type": "text/plain" }).end(`${answer}\n`)
    );
  });
  server.on("error", (err) => console.warn(`dev control not started: ${err.message}`));
  server.listen(DEV_CONTROL_PORT, "127.0.0.1");
  return server;
}
