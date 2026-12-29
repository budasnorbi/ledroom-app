type JsonString = string;

/** master.db's key from .env at build time, "" when it wasn't set (electron.vite.config.ts). */
declare const __REKORDBOX_DB_KEY__: string;
/** Read-only GitHub token for updates from the private repo, "" when unset (auto-update.ts). */
declare const __UPDATE_TOKEN__: string;

type TrpcEvent = {
  procedureName: string;
  data: JsonString;
};

/** rekordbox decks as pushed to the renderer; times are positions at the moment of sending. */
type DjDecksPush = {
  connected: boolean;
  decks: ({
    songId: string | null;
    timeMs: number;
    /** The position rekordbox reported last, not moved on. */
    readMs: number;
    bpm: number;
    playing: boolean;
    fader: number;
    /** Playback speed (1 = normal), to move the time on between updates. */
    rate: number;
  } | null)[];
};

interface Window {
  electron: {
    sendTrpcEvent: (payload: TrpcEvent) => Promise<void>;
    /** Follow the app theme in native UI (Electron nativeTheme.themeSource). */
    setNativeTheme: (source: "system" | "light" | "dark") => void;
    /** Drag these audio files out of the app (to rekordbox / Explorer); call from a dragstart. */
    startFileDrag: (paths: string[]) => void;
    /** Subscribe to live LED frames of the devices chosen with `wledSetLiveDevices`. Returns an unsubscribe fn. */
    onWledLive: (
      cb: (frame: { deviceId: string; width: number; height: number; rgb: Uint8Array }) => void
    ) => () => void;
    /** Subscribe to device changes made by the backend (e.g. a new IP). Returns an unsubscribe fn. */
    onWledDevices: (cb: () => void) => () => void;
    /** Subscribe to a device's effect list changing (new firmware). Returns an unsubscribe fn. */
    onWledCatalog: (cb: (deviceId: string) => void) => () => void;
    /** Subscribe to another process writing shows: the open song's id when its show was replaced, else null. Returns an unsubscribe fn. */
    onShowGenerated: (cb: (songId: string | null) => void) => () => void;
    /** Subscribe to rekordbox deck updates (DJ mode readout). Returns an unsubscribe fn. */
    onDjDecks: (cb: (state: DjDecksPush) => void) => () => void;
    /** Development: a command from the local control (src/backend/dev-control.ts); `cb` says what it did. Returns an unsubscribe fn. */
    onDevCommand: (
      cb: (command: import("./src/backend/dev-control").DevCommand) => string
    ) => () => void;
  };
}
