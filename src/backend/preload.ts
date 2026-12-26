import { ipcRenderer } from "electron";

const electron = require("electron");

electron.contextBridge.exposeInMainWorld("electron", {
  sendTrpcEvent: (param) => ipcRenderer.invoke("trpc", param),
  setNativeTheme: (source) => ipcRenderer.send("theme:set", source),
  startFileDrag: (paths) => ipcRenderer.send("sets:startDrag", paths),
  onWledLive: (cb) => {
    const handler = (_event: unknown, frame: Parameters<typeof cb>[0]): void => cb(frame);
    ipcRenderer.on("wled:live", handler);
    return () => ipcRenderer.removeListener("wled:live", handler);
  },
  onWledDevices: (cb) => {
    const handler = (): void => cb();
    ipcRenderer.on("wled:devices", handler);
    return () => ipcRenderer.removeListener("wled:devices", handler);
  },
  onWledCatalog: (cb) => {
    const handler = (_event: unknown, deviceId: string): void => cb(deviceId);
    ipcRenderer.on("wled:catalog", handler);
    return () => ipcRenderer.removeListener("wled:catalog", handler);
  },
  onShowGenerated: (cb) => {
    const handler = (_event: unknown, songId: string | null): void => cb(songId);
    ipcRenderer.on("show:generated", handler);
    return () => ipcRenderer.removeListener("show:generated", handler);
  },
  onDjDecks: (cb) => {
    const handler = (_event: unknown, state: Parameters<typeof cb>[0]): void => cb(state);
    ipcRenderer.on("dj:decks", handler);
    return () => ipcRenderer.removeListener("dj:decks", handler);
  },
  onDevCommand: (cb) => {
    // the answer goes back to the control, which reports it to the caller
    const handler = (_event: unknown, id: number, command: Parameters<typeof cb>[0]): void =>
      ipcRenderer.send("dev:command:done", id, cb(command));
    ipcRenderer.on("dev:command", handler);
    return () => ipcRenderer.removeListener("dev:command", handler);
  }
} satisfies Window["electron"]);
