export interface DownloadInfo {
  url: string;
  source: string;
}

export interface DownloadFields {
  permalinkUrl: string;
  downloadable: boolean;
  purchaseUrl: string | null;
  description: string | null;
}

const LABELS: Record<string, string> = {
  "drive.google.com": "Google Drive",
  "we.tl": "WeTransfer",
  "wetransfer.com": "WeTransfer",
  "mega.nz": "MEGA",
  "toneden.io": "ToneDen",
  "gate.fm": "Gate.fm",
  "fanlink.to": "Fanlink",
  "bfan.link": "Bfan",
  "hive.co": "Hive",
  "soundcloud.com": "SoundCloud"
};

export function hostOf(url: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function hostMatches(host: string, list: string[]): boolean {
  return list.some((entry) => {
    const h = entry
      .toLowerCase()
      .trim()
      .replace(/^www\./, "");
    return h.length > 0 && (host === h || host.endsWith(`.${h}`));
  });
}

export function sourceLabel(host: string): string {
  for (const [h, label] of Object.entries(LABELS)) {
    if (host === h || host.endsWith(`.${h}`)) return label;
  }
  const parts = host.split(".");
  const name = parts.length >= 2 ? parts[parts.length - 2] : host;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** SoundCloud sometimes wraps outbound links as gate.sc/?url=... */
function unwrap(url: string): string {
  const host = hostOf(url);
  if (host === "gate.sc") {
    try {
      const inner = new URL(url).searchParams.get("url");
      if (inner) return inner;
    } catch {
      /* keep original */
    }
  }
  return url;
}

const URL_RE = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s)\]"'<>]*)?)/gi;

/**
 * Decide whether a track can be downloaded. Priority: native SoundCloud download,
 * then the buy button (any host except non-download hosts), then a download-host link in the description.
 */
export function detectDownload(
  t: DownloadFields,
  opts: { downloadHosts: string[]; nonDownloadHosts: string[] }
): DownloadInfo | null {
  if (t.downloadable) return { url: t.permalinkUrl, source: "SoundCloud" };

  if (t.purchaseUrl) {
    const url = unwrap(t.purchaseUrl.trim());
    const host = hostOf(url);
    if (host && !hostMatches(host, opts.nonDownloadHosts)) {
      return { url: /^https?:\/\//i.test(url) ? url : `https://${url}`, source: sourceLabel(host) };
    }
  }

  if (t.description) {
    for (const m of t.description.matchAll(URL_RE)) {
      const url = unwrap(m[1].replace(/[.,;:!?]+$/, ""));
      const host = hostOf(url);
      if (host && hostMatches(host, opts.downloadHosts)) {
        return {
          url: /^https?:\/\//i.test(url) ? url : `https://${url}`,
          source: sourceLabel(host)
        };
      }
    }
  }
  return null;
}
