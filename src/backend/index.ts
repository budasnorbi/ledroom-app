import { electronApp, is, optimizer } from "@electron-toolkit/utils";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  shell
} from "electron";
import fs from "fs";
import path, { join } from "path";
import { pathToFileURL } from "url";
import icon from "../../resources/icon.png?asset";
import { aiffToWav } from "./aiff-to-wav";
import { relaunch, startAutoUpdate } from "./auto-update";
import {
  applyRestore,
  listBackups,
  lostData,
  requestRestore,
  startProblem
} from "./nest/features/backup/backup-files";
import { moveLegacyUserData } from "./user-data-migration";

// The app was called "electron-trpc-react" before it became LEDroom: bring its
// data (sets, timeline, strips, UI preferences) over to the new folder, before
// anything opens it.
try {
  moveLegacyUserData(
    path.join(app.getPath("appData"), "electron-trpc-react"),
    app.getPath("userData")
  );
} catch (error) {
  dialog.showErrorBox("LEDroom could not start", (error as Error).message);
  process.exit(1); // at once: anything opened now would make new, empty data
}

protocol.registerSchemesAsPrivileged([
  { scheme: "audio", privileges: { stream: true, corsEnabled: true, supportFetchAPI: true } },
  { scheme: "image", privileges: { corsEnabled: true, supportFetchAPI: true } }
]);

import { bootstrapNest } from "./nest/main";
import { callProcedure } from "./trpc-bridge";
import { startDevControl } from "./dev-control";

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = "true";

/**
 * The picture under the cursor while tracks are dragged out of the app: a small
 * accent-blue square (startDrag needs a non-empty image).
 */
const dragIcon = (() => {
  const size = 24;
  const bgra = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) bgra.set([0xe5, 0x6f, 0x1f, 0xff], i * 4);
  return nativeImage.createFromBuffer(bgra, { width: size, height: size });
})();

/** Content types of the audio files the player is served (anything else as MP3). */
const AUDIO_TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg"
};

/** Least time between two rekordbox deck pushes to the renderer (ms). */
const DJ_PUSH_INTERVAL_MS = 33;
/** How often another process's writes to the show database are looked for (ms). */
const OUTSIDE_LOOK_MS = 1000;

/** Still running this long after Windows asked to shut down: the shutdown was called off (ms). */
const SHUTDOWN_OFF_MS = 15_000;

/** Longest the backend may take to close when LEDroom quits (ms). */
const CLOSE_TIMEOUT_MS = 10_000;

async function init() {
  function createWindow(): BrowserWindow {
    const mainWindow = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 960,
      minHeight: 600,
      title: "LEDroom",
      // Matches --background in style.css, so there is no white flash before the page paints.
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b0d12" : "#f6f7f9",
      show: false,
      autoHideMenuBar: true,
      // taskbar / title bar icon while running unpackaged (the installed app has it in its .exe)
      ...(process.platform === "darwin" ? {} : { icon }),
      webPreferences: {
        preload: join(__dirname, "../preload/preload.js"),
        // minimised, the music plays on: its loop and clock sync need the page's timers
        backgroundThrottling: false
      }
    });

    mainWindow.on("ready-to-show", () => {
      mainWindow.show();
    });

    // the hidden song request card is a window too: "window-all-closed" would wait for it
    mainWindow.on("closed", () => {
      if (process.platform !== "darwin") app.quit();
    });

    mainWindow.webContents.setWindowOpenHandler((details) => {
      // never hand file:, ms-*: etc. to the OS
      if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url);
      return { action: "deny" };
    });

    // HMR for renderer base on electron-vite cli.
    // Load the remote URL for development or the local html file for production.
    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
      mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
    } else {
      mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
    }

    return mainWindow;
  }

  // Quitting: let the backend switch off what the show lit first, so the strip
  // doesn't keep looping its last effect (Electron runs no shutdown hooks itself),
  // and close its database connections. Hooked before the backend starts, so a
  // quit while it starts waits for it too: a query still running at exit (the
  // rekordbox library read at start) answers into a torn-down Node and aborts the
  // process ("FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw").
  let backend: ReturnType<typeof bootstrapNest> | null = null;
  let quitting = false;
  let closed = false;
  app.on("before-quit", (event) => {
    if (closed || !backend) {
      quitting = true; // not started: nothing to close
      return;
    }
    // also asked again meanwhile (the window's "closed", then "window-all-closed")
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    const done = backend.then((b) => b.close()).catch(() => undefined);
    // never hang: the lock would keep LEDroom from being opened again
    void Promise.race([done, new Promise((res) => setTimeout(res, CLOSE_TIMEOUT_MS))]).then(() => {
      closed = true;
      app.quit();
    });
  });

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  await app.whenReady().then(async () => {
    protocol.handle("audio", async (request) => {
      try {
        // inside the try: a malformed URL is a missing file, not a failed request
        const filePath = decodeURIComponent(request.url.replace("audio:///", ""));
        const ext = path.extname(filePath).toLowerCase();
        // Async read: a sync read of a whole song blocks the main process (and the UI with it).
        let data: Buffer = await fs.promises.readFile(filePath);
        let contentType = AUDIO_TYPES[ext] ?? "audio/mpeg";
        // Chromium can't decode AIFF: hand it the same samples as WAV
        if (ext === ".aif" || ext === ".aiff" || ext === ".aifc") {
          const wav = await aiffToWav(data);
          if (!wav) return new Response(null, { status: 415 });
          data = wav;
          contentType = "audio/wav";
        }
        // the bytes of this file only: a Buffer may be a view into a larger pooled ArrayBuffer
        // never a SharedArrayBuffer (a file read), which the Response type rules out
        return new Response(
          new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength),
          {
            status: 200,
            // the length too: without it Chromium reads a WAV as a live stream (duration
            // Infinity), so the player can't show its length or seek in it
            headers: { "Content-Type": contentType, "Content-Length": String(data.byteLength) }
          }
        );
      } catch {
        return new Response(null, { status: 404 });
      }
    });
    protocol.handle("image", async (request) => {
      try {
        const filePath = decodeURIComponent(request.url.replace("image:///", ""));
        return await net.fetch(pathToFileURL(filePath).toString());
      } catch {
        return new Response(null, { status: 404 });
      }
    });
    // Set app user model id for windows
    // (matches appId in electron-builder.yml: taskbar grouping and pinned shortcuts)
    electronApp.setAppUserModelId("com.ledroom.app");
    // unpackaged on macOS the Dock shows Electron's own icon (the built app has LEDroom's in its bundle)
    if (!app.isPackaged) app.dock?.setIcon(icon);
    await offerLostData();
    if (quitting) return; // quit before the app was ready: don't start the backend at all
    // assigned before it runs: a quit can come in while its first step still runs
    backend = Promise.resolve().then(bootstrapNest);
    const { trpc, led, decks, autoGen, sleep, wake } = await backend;
    if (quitting) return; // quitting while it started: no window
    startAutoUpdate();

    // The renderer's theme preference also drives native UI (dialogs, scrollbars).
    ipcMain.on("theme:set", (_, source: "system" | "light" | "dark") => {
      if (source === "system" || source === "light" || source === "dark") {
        nativeTheme.themeSource = source;
      }
    });

    // Set builder: tracks dragged out of the app as real files, so rekordbox (or
    // Explorer) takes them like a drop from the file manager. Only existing files go.
    ipcMain.on("sets:startDrag", (event, paths: unknown) => {
      if (!Array.isArray(paths)) return;
      const files = paths.filter(
        (p): p is string => typeof p === "string" && path.isAbsolute(p) && fs.existsSync(p)
      );
      if (!files.length) return;
      event.sender.startDrag({ file: files[0], files, icon: dragIcon });
    });

    ipcMain.handle("trpc", (_, payload: TrpcEvent) => callProcedure(trpc.caller, payload));

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on("browser-window-created", (_, window) => {
      optimizer.watchWindowShortcuts(window);
    });

    // reassigned when macOS reopens the window from the dock: the pushes below read the current one
    let mainWindow = createWindow();
    // A reload (Ctrl+R, dev reload) drops the renderer's audio without any cleanup
    // reaching the backend, so stop the show here or the strip keeps playing.
    const stopOnReload = (win: BrowserWindow) =>
      win.webContents.on("did-start-loading", () => led.stop());
    stopOnReload(mainWindow);

    // Asleep or shut down, nothing here switches the strips off any more: they go off first.
    const wakeUp = () => {
      if (!quitting) wake();
    };
    powerMonitor.on("suspend", () => void sleep());
    powerMonitor.on("resume", wakeUp);
    const darkOnShutdown = (win: BrowserWindow) => {
      win.on("query-session-end", () => {
        void sleep();
        setTimeout(wakeUp, SHUTDOWN_OFF_MS);
      });
      // certain now; the lights may be on again when another program held it up
      win.on("session-end", () => void sleep());
    };
    darkOnShutdown(mainWindow);

    // Live LED frames (main -> renderer). The IPC tRPC bridge is request/response
    // only, so streamed data goes over a dedicated push channel.
    led.onLiveFrame((frame) => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send("wled:live", frame);
    });
    // Devices changed by the backend (a strip found under a new IP): the renderer
    // refetches, so it doesn't save its stale copy back over the change.
    led.onDevicesChanged(() => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send("wled:devices");
    });
    // Development: Claude drives the editor (loop, seek) over a local port while it measures the strips.
    if (!app.isPackaged) {
      const answers = new Map<number, (answer: string) => void>();
      let nextId = 0;
      ipcMain.on("dev:command:done", (_, id: number, answer: unknown) => {
        answers.get(id)?.(String(answer));
        answers.delete(id);
      });
      const control = startDevControl((command) => {
        if (mainWindow.isDestroyed()) return Promise.resolve("no window");
        // done here: a window running old code is what a reload is for
        if (command.name === "reload") {
          mainWindow.webContents.reload();
          return Promise.resolve("reloading the editor window");
        }
        const id = ++nextId;
        mainWindow.webContents.send("dev:command", id, command);
        return new Promise((resolve) => answers.set(id, resolve));
      });
      app.on("will-quit", () => control.close());
    }
    // A strip's effect list changed (new firmware): the renderer reloads it.
    led.onCatalogChanged((deviceId) => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send("wled:catalog", deviceId);
    });

    // A show written by another process (the background generator, tools/show-gen in a
    // terminal): the editor shows it if that song is open.
    led.onOutsideWrite((songId) => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send("show:generated", songId);
    });
    const lookOutside = () => {
      try {
        led.takeOutsideShow();
      } catch (error) {
        console.warn(error);
      }
    };
    autoGen.onGenerated(lookOutside);
    setInterval(lookOutside, OUTSIDE_LOOK_MS);

    // rekordbox deck updates for the DJ mode readout, pushed as they happen (at most
    // every DJ_PUSH_INTERVAL_MS; the renderer moves the time on smoothly between them).
    let lastDeckPush = 0;
    let deckPushTimer: NodeJS.Timeout | null = null;
    const pushDecks = () => {
      deckPushTimer = null;
      lastDeckPush = Date.now();
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send("dj:decks", decks.snapshot());
    };
    decks.onChange(() => {
      if (deckPushTimer) return;
      deckPushTimer = setTimeout(
        pushDecks,
        Math.max(0, DJ_PUSH_INTERVAL_MS - Math.abs(Date.now() - lastDeckPush))
      );
    });

    app.on("activate", function () {
      // Dock icon clicked: bring the main window back. Not "no windows open": the
      // hidden song-request overlay is a window too, and would block this.
      if (mainWindow.isDestroyed()) {
        mainWindow = createWindow();
        stopOnReload(mainWindow);
        darkOnShutdown(mainWindow);
      } else {
        mainWindow.show();
      }
    });

    // LEDroom opened a second time: that one quits (see the lock below), this one comes forward
    app.on("second-instance", () => {
      if (quitting) return relaunch(); // still closing: opened again right after
      if (mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    });
  });

  // Quit when all windows are closed, except on macOS. There, it's common
  // for applications and their menu bar to stay active until the user quits
  // explicitly with Cmd + Q.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}

// Two running at once would both drive the strips and save over each other's edits.
if (!app.requestSingleInstanceLock()) app.quit();
// init() is async: a failure rejects its promise (a try/catch around the call never saw it)
else {
  try {
    // a backup picked in Settings: before the backend opens the databases
    applyRestore(app.getPath("userData"));
  } catch (error) {
    dialog.showErrorBox(
      "The backup was not put back",
      `LEDroom starts with the data it had.\n\n${(error as Error).message}`
    );
  }
  init().catch(async (error) => {
    console.error(error);
    const message = String(error?.message ?? error);
    if (!(await offerRestore(message)))
      dialog.showErrorBox(
        "LEDroom could not start",
        [startProblem(message).help, message].filter(Boolean).join("\n\n")
      );
    app.quit();
  });
}

/** Before the backend opens (and makes) the databases: an empty one can come back from a backup. */
async function offerLostData(): Promise<void> {
  const userData = app.getPath("userData");
  const lost = lostData(userData);
  if (!lost) return;
  const { backup, sets, shows } = lost;
  const held = [shows && `${backup.songs} songs with a show`, sets && `${backup.sets} DJ sets`];
  const { response } = await dialog.showMessageBox({
    type: "warning",
    title: "LEDroom",
    message: `LEDroom's ${shows ? "shows" : "DJ sets"}${shows && sets ? " and DJ sets" : ""} are gone.`,
    detail: `The saved data is empty, which a power cut can cause. Put back the backup of ${new Date(backup.at).toLocaleString()} (${held.filter(Boolean).join(", ")})?`,
    buttons: ["Put the backup back", "Start empty"],
    defaultId: 0,
    cancelId: 1
  });
  if (response !== 0) return;
  try {
    requestRestore(userData, backup.name, sets, shows);
    applyRestore(userData); // nothing has them open yet
  } catch (error) {
    dialog.showErrorBox("The backup was not put back", (error as Error).message);
  }
}

/** A damaged database keeps LEDroom from starting, so also from Settings: offers the newest backup here. */
async function offerRestore(message: string): Promise<boolean> {
  const { damaged } = startProblem(message);
  const sets = damaged === "sets";
  const userData = app.getPath("userData");
  const [newest] = listBackups(userData);
  if (!newest || !damaged) return false;
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: "LEDroom could not start",
    message: "LEDroom's saved data could not be opened.",
    detail: `${message}\n\nPut back the backup of ${new Date(newest.at).toLocaleString()} (${sets ? `${newest.sets} DJ sets` : `${newest.songs} songs with a show`})? The files that do not open are kept in backups/replaced.`,
    buttons: ["Put the backup back", "Close LEDroom"],
    defaultId: 0,
    cancelId: 1
  });
  if (response === 0) {
    requestRestore(userData, newest.name, sets, !sets); // only the one that does not open
    relaunch();
  }
  return true;
}
