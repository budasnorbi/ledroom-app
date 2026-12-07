import { useSyncExternalStore } from "react";

/** Minimal typing for the SoundCloud Widget API (https://developers.soundcloud.com/docs/api/html5-widget). */
export interface ScWidget {
  bind(event: string, cb: () => void): void;
  unbind(event: string): void;
  setVolume(volume: number): void;
  play(): void;
  seekTo(ms: number): void;
  getDuration(cb: (ms: number) => void): void;
}
interface ScGlobal {
  Widget: ((iframe: HTMLIFrameElement) => ScWidget) & { Events: Record<string, string> };
}

const ORIGIN = "https://w.soundcloud.com";

/**
 * Talks to a SoundCloud player iframe with the widget's own postMessage protocol, instead of
 * loading SoundCloud's api.js into LEDroom's window (where any script can call the backend).
 * shortcut: the message format mirrors api.js (JSON {method, value}, events subscribed with
 * addEventListener after "ready"); if the shared volume stops applying, check it against api.js.
 */
function widget(iframe: HTMLIFrameElement): ScWidget {
  const handlers = new Map<string, () => void>();
  const pending = new Map<string, ((value: number) => void)[]>();
  let ready = false;
  const queue: string[] = [];
  const post = (method: string, value?: unknown) => {
    const msg = JSON.stringify(value === undefined ? { method } : { method, value });
    if (ready) iframe.contentWindow?.postMessage(msg, ORIGIN);
    else queue.push(msg);
  };
  const onMessage = (e: MessageEvent) => {
    if (e.origin !== ORIGIN || e.source !== iframe.contentWindow) return;
    let msg: { method?: string; value?: unknown };
    try {
      msg = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
    } catch {
      return;
    }
    if (!msg?.method) return;
    if (msg.method === "ready") {
      ready = true;
      for (const m of queue.splice(0)) iframe.contentWindow?.postMessage(m, ORIGIN);
    }
    const waiting = pending.get(msg.method);
    if (waiting?.length) return waiting.shift()!(Number(msg.value));
    handlers.get(msg.method)?.();
  };
  window.addEventListener("message", onMessage);
  return {
    bind(event, cb) {
      handlers.set(event, cb);
      if (event !== "ready") post("addEventListener", event);
    },
    unbind(event) {
      handlers.delete(event);
      if (event !== "ready") post("removeEventListener", event);
      if (!handlers.size) window.removeEventListener("message", onMessage);
    },
    setVolume: (v) => post("setVolume", v),
    play: () => post("play"),
    seekTo: (ms) => post("seekTo", ms),
    getDuration(cb) {
      pending.set("getDuration", [...(pending.get("getDuration") ?? []), cb]);
      post("getDuration");
    }
  };
}

const SC: ScGlobal = {
  Widget: Object.assign(widget, { Events: { READY: "ready", PLAY: "play" } })
};

/** The widget controller (kept async: the standalone app loaded SoundCloud's script here). */
export function loadWidgetApi(): Promise<ScGlobal> {
  return Promise.resolve(SC);
}

// Shared volume (0-100) for every player, remembered in this browser.
const KEY = "remix-digest:volume";
const listeners = new Set<() => void>();
let volume = (() => {
  try {
    const v = Number(localStorage.getItem(KEY));
    return localStorage.getItem(KEY) !== null && v >= 0 && v <= 100 ? v : 70;
  } catch {
    return 70;
  }
})();

export function getVolume(): number {
  return volume;
}

export function setVolume(v: number): void {
  volume = Math.round(Math.min(100, Math.max(0, v)));
  try {
    localStorage.setItem(KEY, String(volume));
  } catch {
    /* storage unavailable */
  }
  listeners.forEach((l) => l());
}

export function subscribeVolume(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useVolume(): number {
  return useSyncExternalStore(subscribeVolume, getVolume);
}
