import { useEffect, useRef, useState } from "react";
import { Segmented } from "../ui/segmented";
import { RunControls, StatusBanner } from "./components/StatusBanner";
import { VolumeControl } from "./components/VolumeControl";
import { FeedPage } from "./pages/FeedPage";
import { FollowingPage } from "./pages/FollowingPage";
import { PlaylistPage } from "./pages/PlaylistPage";
import { SettingsPage } from "./pages/SettingsPage";

const TABS = [
  { value: "feed", label: "Feed" },
  { value: "following", label: "Following" },
  { value: "playlist", label: "Playlist" },
  { value: "settings", label: "Settings" }
] as const;
type DigestTab = (typeof TABS)[number]["value"];

const TAB_KEY = "remix-digest:tab";
const readTab = (): DigestTab => {
  const v = localStorage.getItem(TAB_KEY);
  return TABS.some((t) => t.value === v) ? (v as DigestTab) : "feed";
};

/**
 * Remix Digest: downloadable SoundCloud remixes and bootlegs of songs worth playing, found by
 * a search you start with Run now (up to 500 SoundCloud requests a day, set in Settings) and ranked by your likes.
 */
export function RemixDigestPage() {
  const [tab, setTabState] = useState<DigestTab>(readTab);
  const setTab = (t: DigestTab) => {
    setTabState(t);
    localStorage.setItem(TAB_KEY, t);
  };

  // Publish the sticky header's height and bottom edge, so open song groups can stick right below it.
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = header.current;
    if (!el) return;
    const set = () => {
      const root = document.documentElement.style;
      root.setProperty("--header-h", `${el.offsetHeight}px`);
      root.setProperty("--header-bottom", `${el.getBoundingClientRect().bottom}px`);
    };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 pb-16">
        <header
          ref={header}
          className="sticky top-0 z-40 -mx-4 mb-2 flex flex-wrap items-center gap-x-4 gap-y-3 bg-background/95 px-4 py-3 backdrop-blur"
        >
          <Segmented
            value={tab}
            onChange={setTab}
            aria-label="Remix Digest page"
            options={[...TABS]}
          />
          <div className="ml-auto flex items-center gap-4">
            <RunControls />
            <VolumeControl />
          </div>
        </header>
        <StatusBanner />
        {tab === "feed" ? (
          <FeedPage />
        ) : tab === "following" ? (
          <FollowingPage />
        ) : tab === "playlist" ? (
          <PlaylistPage />
        ) : (
          <SettingsPage />
        )}
      </div>
    </div>
  );
}
