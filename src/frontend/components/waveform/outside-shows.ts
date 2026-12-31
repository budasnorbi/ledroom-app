import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { toast } from "sonner";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import {
  isEditing,
  isHeld,
  replaceRegions,
  resetHistory,
  unrecorded
} from "../../utils/region-history";
import { HISTORY_RESAVE_MS } from "./history-view";
import type { OpenSong } from "./region-edits";
import { labelRegion } from "./region-look";
import type { regionSaves } from "./region-saves";

const logError = (err: unknown) => console.error(err);

/** Changes of the open song's regions made outside the editor: renumbered effects, generated shows. */
export function outsideShows(
  regionsPlugin: RegionsPlugin,
  open: OpenSong,
  { hold, release, discard }: ReturnType<typeof regionSaves>,
  undoAction: () => () => void
) {
  const { songId } = open;
  /**
   * Take the effect numbers as saved now and label the regions again: loading a device's
   * catalog moves regions to their effect's number in it (effect-names.ts).
   */
  const takeSavedRegions = (): Promise<void> => {
    const asked = useWavesurferStore.getState().ledRegions;
    return trpcClient.ledListRegions
      .query({ songId })
      .then((fresh) => {
        if (open.disposed) return;
        // an edit that isn't in `fresh` yet must not be reverted: read again after it
        if (isEditing() || useWavesurferStore.getState().ledRegions !== asked) {
          setTimeout(() => !open.disposed && takeSavedRegions(), HISTORY_RESAVE_MS);
          return;
        }
        let renumbered = false;
        unrecorded(() => {
          for (const data of fresh) {
            const now = useWavesurferStore.getState().ledRegions[data.id];
            if (!now) continue; // a show made in the background: onShowGenerated draws it
            // only the effect's number and name: an edit whose save failed must not be half taken back
            const { fx, fxName } = data.effect;
            if (now.effect.fxName && now.effect.fxName !== fxName) continue;
            if (now.effect.fx !== fx) renumbered = true;
            // unchanged ones stay the same object: a toast's Undo still knows its change
            if (now.effect.fx !== fx || now.effect.fxName !== fxName)
              useWavesurferStore
                .getState()
                .setLedRegion({ ...now, effect: { ...now.effect, fx, fxName } });
          }
        });
        // the undo steps hold the numbers of the old effect list
        if (renumbered) resetHistory();
        const { ledRegions } = useWavesurferStore.getState();
        for (const region of regionsPlugin.getRegions()) labelRegion(region, ledRegions[region.id]);
      })
      .catch(logError);
  };
  // a strip came back with another effect list (new firmware): its regions may have moved
  const stopCatalogWatch = window.electron.onWledCatalog?.(() => takeSavedRegions());
  // the open song's show was written by another process (tools/show-gen, in the background
  // or in a terminal): taken whole as one undo step, else the next edit would mix two shows
  let announced = 0;
  const takeShow = async (nth: number): Promise<void> => {
    if (open.disposed || nth !== announced) return;
    const { ledRegions } = useWavesurferStore.getState();
    const show = open.loaded ? await trpcClient.ledListRegions.query({ songId }) : null;
    if (open.disposed || nth !== announced) return;
    const had = Object.keys(ledRegions).length;
    // edited or undone meanwhile: `show` may be from before that, and is read again
    const current = useWavesurferStore.getState().ledRegions === ledRegions;
    // loaded with it
    if (
      current &&
      show?.length === had &&
      show.every((r) => JSON.stringify(r) === JSON.stringify(ledRegions[r.id]))
    )
      return release();
    // a region in the hand is put down first: undo brings it back as it was left
    if (!show || !current || isHeld()) {
      setTimeout(() => takeShow(nth).catch(takeFailed), HISTORY_RESAVE_MS);
      return;
    }
    open.replacements++;
    discard(); // edits of the old show: undo brings them back with it
    replaceRegions(Object.fromEntries(show.map((r) => [r.id, r])), true);
    toast(
      !show.length
        ? "This song's show was removed outside the editor"
        : had
          ? "This song got a new show"
          : "This song got a generated show",
      { action: { label: "Undo", onClick: undoAction() } }
    );
  };
  const takeFailed = (error: unknown) => {
    logError(error);
    release();
  };
  const stopShowWatch = window.electron.onShowGenerated?.((id) => {
    if (id !== songId) return;
    const nth = ++announced;
    void queryClient.invalidateQueries(trpc.songSettings.queryFilter({ songId }));
    void queryClient.invalidateQueries(trpc.generatedShow.queryFilter({ songId }));
    hold();
    takeShow(nth).catch(takeFailed);
  });

  return {
    takeSavedRegions,
    dispose: () => {
      stopCatalogWatch?.();
      stopShowWatch?.();
    }
  };
}
