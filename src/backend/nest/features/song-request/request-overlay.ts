import { execFile } from "child_process";
import { BrowserWindow, screen } from "electron";
import type { RequestAlert } from "./server";

/** How long a found rekordbox window position is trusted (it rarely moves mid-set). */
const LOOKUP_EVERY_MS = 60_000;

// Windows: the middle of rekordbox's main window in physical pixels ("x,y"), via user32 from
// PowerShell (no native module). DPI-aware, so mixed-scale monitors report real pixels.
const FIND_REKORDBOX = `
$ErrorActionPreference='SilentlyContinue'
Add-Type @"
using System; using System.Runtime.InteropServices;
public struct LR { public int L, T, R, B; }
public static class LW {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out LR r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
"@
[LW]::SetProcessDPIAware() | Out-Null
$p = Get-Process rekordbox | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p -and -not [LW]::IsIconic($p.MainWindowHandle)) {
  $r = New-Object LR
  if ([LW]::GetWindowRect($p.MainWindowHandle, [ref]$r)) { "$([int](($r.L + $r.R) / 2)),$([int](($r.T + $r.B) / 2))" }
}`;

// macOS: the middle of rekordbox's main window in points ("x,y"), via CoreGraphics from JXA.
// Bounds need no Screen Recording / Accessibility permission. 17 = on screen only (not
// minimized) | no desktop elements; layer 0 = normal app windows.
const FIND_REKORDBOX_MAC = `ObjC.import("CoreGraphics");
const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0)));
const w = list.find((w) => w.kCGWindowOwnerName === "rekordbox" && w.kCGWindowLayer === 0);
w ? Math.round(w.kCGWindowBounds.X + w.kCGWindowBounds.Width / 2) + "," +
  Math.round(w.kCGWindowBounds.Y + w.kCGWindowBounds.Height / 2) : "";`;

/** The middle of rekordbox's window, or null (not running, minimized, not Windows/macOS). */
export function rekordboxCenter(): Promise<{ x: number; y: number } | null> {
  const [cmd, args] =
    process.platform === "win32"
      ? [
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            FIND_REKORDBOX
          ]
        ]
      : process.platform === "darwin"
        ? ["osascript", ["-l", "JavaScript", "-e", FIND_REKORDBOX_MAC]]
        : [null, []];
  if (!cmd) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 8000, encoding: "utf8" }, (err, stdout) => {
      const m = /(-?\d+),(-?\d+)/.exec(stdout ?? "");
      resolve(!err && m ? { x: Number(m[1]), y: Number(m[2]) } : null);
    });
  });
}

const WIDTH = 380;
const HEIGHT = 132;
const MARGIN = 24;
/** The unread pill goes away by itself after this long without a new request. */
const UNREAD_FOR_MS = 60_000;

// The card fades after 8 s; the pill with the unread count stays until cleared (1 min, or the list seen).
// Texts arrive as JSON and go in with textContent (no HTML from guests).
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;user-select:none}
#wrap{position:fixed;right:0;bottom:0;display:flex;flex-direction:column;align-items:flex-end;gap:8px}
#card{width:${WIDTH - 16}px;box-sizing:border-box;padding:12px 16px;border-radius:14px;color:#fff;
background:rgba(40,8,70,.92);border:2px solid #b388ff;box-shadow:0 6px 24px rgba(0,0,0,.5);
opacity:0;transform:translateY(12px);transition:opacity .3s,transform .3s}
#card.on{opacity:1;transform:none}
#head{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#ffd36b}
#title{margin-top:4px;font-size:17px;font-weight:700;line-height:1.25;overflow:hidden;
display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
#pill{display:none;padding:5px 12px;border-radius:999px;background:#b388ff;color:#1a0433;font-size:13px;font-weight:700}
</style></head><body><div id="wrap"><div id="card"><div id="head"></div><div id="title"></div></div><div id="pill"></div></div>
<script>
let fade;
const $ = (id) => document.getElementById(id);
window.showAlert = (a, unread) => {
  $("head").textContent = "New song request";
  $("title").textContent = a.text;
  $("pill").textContent = "🎵 " + unread + " new request" + (unread > 1 ? "s" : "");
  $("pill").style.display = "block";
  $("card").classList.add("on");
  clearTimeout(fade);
  fade = setTimeout(() => $("card").classList.remove("on"), 8000);
};
</script></body></html>`;

const SOURCE: Record<string, string> = {
  youtube: "YouTube link",
  soundcloud: "SoundCloud link",
  spotify: "Spotify link",
  apple: "Apple Music link"
};

/** The song as the card shows it: "Artist – Title", or the kind of link while the title is unknown. */
export function alertText(a: RequestAlert): string {
  if (!a.title || /^https?:\/\//.test(a.title)) return SOURCE[a.source] ?? "Song link";
  return a.artists.length ? `${a.artists.join(", ")} – ${a.title}` : a.title;
}

/**
 * A small always-on-top card in the bottom right corner of the screen the
 * mouse is on (rekordbox's, while mixing) that shows each new request over
 * rekordbox in full screen. Click-through and never focused, so it can't get
 * in the way of the mix.
 */
export class RequestOverlay {
  private win: BrowserWindow | null = null;
  private loaded: Promise<unknown> | null = null;
  private unread = 0;
  private expire: NodeJS.Timeout | null = null;
  private rekordbox: { at: number; point: Promise<{ x: number; y: number } | null> } | null = null;

  notify(alert: RequestAlert): void {
    let win: BrowserWindow;
    try {
      win = this.window();
    } catch {
      return; // not under Electron (tests)
    }
    this.unread++;
    const payload = JSON.stringify({ text: alertText(alert) });
    const unread = this.unread;
    void Promise.all([this.loaded, this.targetPoint()])
      .then(([, point]) => {
        if (win.isDestroyed() || !this.unread) return; // seen in the list meanwhile
        const d = screen.getDisplayNearestPoint(point).bounds;
        win.setBounds({
          x: d.x + d.width - WIDTH - MARGIN,
          y: d.y + d.height - HEIGHT - MARGIN,
          width: WIDTH,
          height: HEIGHT
        });
        if (!win.isVisible()) win.showInactive();
        win.setAlwaysOnTop(true, "screen-saver"); // re-assert: a full-screen app may have taken the top
        return win.webContents.executeJavaScript(`showAlert(${payload}, ${unread})`);
      })
      .catch(() => undefined); // the card failed to load or was closed: no alert this time
    if (this.expire) clearTimeout(this.expire);
    this.expire = setTimeout(() => this.clear(), UNREAD_FOR_MS);
  }

  /**
   * A point on the screen the card goes to: the middle of rekordbox's window
   * (looked up at most once a minute), else the mouse's screen.
   */
  private async targetPoint(): Promise<{ x: number; y: number }> {
    const cursor = screen.getCursorScreenPoint();
    if (!this.rekordbox || Date.now() - this.rekordbox.at > LOOKUP_EVERY_MS) {
      this.rekordbox = { at: Date.now(), point: rekordboxCenter() };
    }
    const physical = await this.rekordbox.point;
    if (!physical) return cursor;
    try {
      // GetWindowRect reports physical pixels; Electron places windows in DIPs
      return process.platform === "win32" ? screen.screenToDipPoint(physical) : physical;
    } catch {
      return cursor;
    }
  }

  /** The DJ has seen the list: hide the card and the unread count. */
  clear(): void {
    this.unread = 0;
    if (this.expire) clearTimeout(this.expire);
    this.expire = null;
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  destroy(): void {
    this.clear();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true);
    // skipTransformProcessType: otherwise macOS turns LEDroom into a Dock-less background app
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    });
    this.loaded = win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
    this.win = win;
    return win;
  }
}
