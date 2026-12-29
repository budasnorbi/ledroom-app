/**
 * Stand-ins for the waveform's modules (no canvas or audio in tests); the regions plugin stays
 * the real one. Each test mocks them by path, since vi.mock counts per test file:
 *
 *   vi.mock("wavesurfer.js", async () =>
 *     (await import("./fake-wavesurfer")).waveSurferModule((ws) => (h.ws = ws), () => h.duration));
 *   vi.mock("wavesurfer.js/dist/webaudio.js", async () =>
 *     (await import("./fake-wavesurfer")).webAudioModule());
 */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function -- a fake WaveSurfer */
import { vi } from "vitest";

export const showDeviceModule = () => ({
  showCatalog: () => null,
  fetchShowCatalog: () => new Promise(() => undefined)
});
export const minimapModule = () => ({
  setupMinimap: () => ({ applyTheme: () => undefined, dispose: () => undefined })
});
export const timelineModule = () => ({
  default: { create: () => ({ setOptions: () => undefined }) }
});
export const minimapPluginModule = () => ({ default: { create: () => ({}) } });
export const webAudioModule = () => ({
  default: class {
    paused = true;
    currentTime = 0;
    destroy() {}
  }
});

/** The player: setTime tells seeking, then timeupdate, as wavesurfer does. */
export const waveSurferModule = (onCreate: (ws: any) => void, duration = () => 60) => ({
  default: {
    create: ({ container }: { container: HTMLElement }) => {
      const on: Record<string, Set<(...a: any[]) => void>> = {};
      const view = container.appendChild(document.createElement("div"));
      const wrapper = view.appendChild(document.createElement("div"));
      let time = 0;
      const ws: any = {
        options: {},
        on: (e: string, f: any) => ((on[e] ??= new Set()).add(f), () => on[e].delete(f)),
        once: (e: string, f: any) => ws.on(e, f),
        emit: (e: string, ...a: any[]) => on[e]?.forEach((f) => f(...a)),
        registerPlugin: (p: any) => p._init?.(ws),
        getWrapper: () => wrapper,
        getDuration: duration,
        getDecodedData: () => null,
        getCurrentTime: () => time,
        getWidth: () => 1000,
        getScroll: () => 0,
        setScroll: () => undefined,
        setOptions: () => undefined,
        zoom: () => undefined,
        isPlaying: () => false,
        pause: () => undefined,
        setMuted: () => undefined,
        playPause: vi.fn(),
        setTime: (t: number) => {
          time = Math.max(0, Math.min(t, duration()));
          ws.emit("seeking", time);
          ws.emit("timeupdate", time);
        },
        destroy: () => view.remove()
      };
      onCreate(ws);
      return ws;
    }
  }
});
