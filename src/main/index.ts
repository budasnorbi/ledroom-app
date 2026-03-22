import { electronApp, is, optimizer } from "@electron-toolkit/utils";
import { app, BrowserWindow, ipcMain, net, protocol, shell } from "electron";
import fs from "fs";
import path, { join } from "path";

protocol.registerSchemesAsPrivileged([
  { scheme: "audio", privileges: { stream: true, corsEnabled: true, supportFetchAPI: true } },
  { scheme: "image", privileges: { corsEnabled: true, supportFetchAPI: true } }
]);

import { bootstrapNest } from "./nest/main";

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = "true";

async function init() {
  function createWindow() {
    const mainWindow = new BrowserWindow({
      width: 900,
      height: 670,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, "../preload/preload.js")
      }
    });

    mainWindow.on("ready-to-show", () => {
      mainWindow.show();
    });

    mainWindow.webContents.setWindowOpenHandler((details) => {
      shell.openExternal(details.url);
      return { action: "deny" };
    });

    // HMR for renderer base on electron-vite cli.
    // Load the remote URL for development or the local html file for production.
    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
      mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
    } else {
      mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
    }
  }

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  app.whenReady().then(async () => {
    protocol.handle("audio", (request) => {
      const filePath = decodeURIComponent(request.url.replace("audio:///", ""));
      const ext = path.extname(filePath).toLowerCase();
      const contentType = ext === ".wav" ? "audio/wav" : ext === ".flac" ? "audio/flac" : "audio/mpeg";

      try {
        const data = fs.readFileSync(filePath);
        return new Response(data.buffer as ArrayBuffer, {
          status: 200,
          headers: { "Content-Type": contentType }
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
    protocol.handle("image", (request) =>
      net.fetch(request.url.replace("image://", "file://"))
    );
    // Set app user model id for windows
    electronApp.setAppUserModelId("com.electron");
    const { trpc } = await bootstrapNest();

    ipcMain.handle("trpc", (_, payload: TrpcEvent) => {
      // eslint-disable-next-line @typescript-eslint/ban-types
      return (trpc.caller[payload.procedureName as keyof typeof trpc.caller] as Function)?.(
        JSON.parse(payload.data)
      );
    });

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on("browser-window-created", (_, window) => {
      optimizer.watchWindowShortcuts(window);
    });

    createWindow();

    app.on("activate", function () {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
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

try {
  init();
} catch (error) {
  app.quit();
}
