import { useMemo, useState } from "react";

import { SongsList } from "@backend/nest/features/rekordbox-db/table.types";
import { LucideFileQuestion } from "lucide-react";
import { useDebounce } from "use-debounce";
import { LedStageEditor } from "./components/LedStageEditor";
import { Button } from "./components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList
} from "./components/ui/combobox";
import { Dialog, DialogContent, DialogTrigger } from "./components/ui/dialog";
import { Spinner } from "./components/ui/spinner";
import { WavesurferPlayer } from "./components/WavesurferPlayer";
import { useWavesurferStore } from "./store/wavesurfer.store";
import { trpc } from "./utils/trpc";

function App() {
  const songsList = trpc.getSongsList.useQuery();

  const [searchValue, setSearchValue] = useState("");
  const [debouncedSearchValue] = useDebounce(searchValue, 500);

  const [selectedSong, selectSong] = useState<SongsList[number] | null>(null);
  const { selectedRegion } = useWavesurferStore();

  const comboboxItems = useMemo(() => {
    if (!songsList.data) return [];

    const query = debouncedSearchValue.toLowerCase();
    if (!query) return songsList.data.slice(0, 100); // show first 100 when empty

    return songsList.data
      .filter(
        (song) =>
          song.Title?.toLowerCase().includes(query) || song.Title?.toLowerCase().includes(query)
      )
      .slice(0, 100); // cap results
  }, [songsList.data, debouncedSearchValue]);

  if (songsList.isLoading) {
    return (
      <div className="flex items-center justify-center w-full h-25">
        <Spinner className="size-8" />
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full gap-y-1">
      <div className="flex flex-row">
        <Combobox
          items={comboboxItems}
          onInputValueChange={setSearchValue}
          inputValue={searchValue}
          onValueChange={(value) => {
            const song = songsList.data?.find((s) => s.ID === value) ?? null;
            if (!song) return;
            selectSong(song);
          }}
          value={selectedSong?.Title ?? ""}
        >
          <ComboboxInput placeholder="Search songs…" />
          <ComboboxContent>
            <ComboboxList>
              {(item: SongsList[number]) => (
                <ComboboxItem key={item.ID} value={item.ID}>
                  <div className="flex items-center gap-2.5 w-full min-w-0">
                    {item.ImagePath ? (
                      <img src={item.ImagePath} className="object-cover rounded size-8 shrink-0" />
                    ) : (
                      <div className="flex items-center justify-center rounded bg-zinc-700 size-8 shrink-0">
                        <LucideFileQuestion className="size-4 text-zinc-400" />
                      </div>
                    )}
                    <span className="text-sm truncate">{item.Title}</span>
                  </div>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        <Dialog>
          <DialogTrigger>
            <Button
              className="w-full h-full text-white border-none rounded-none cursor-pointer bg-zinc-900 hover:bg-zinc-600"
              variant={"default"}
            >
              Stage
            </Button>
          </DialogTrigger>
          <DialogContent className="top-0 left-0 flex items-center justify-center h-full border-none rounded-none sm:max-w-full -translate-x-0 -translate-y-0">
            <LedStageEditor />
          </DialogContent>
        </Dialog>
      </div>
      {selectedSong && <WavesurferPlayer songId={selectedSong.ID} />}
      <div className="flex">
        <div className="basis-1/2">{JSON.stringify(selectedRegion)}</div>
      </div>
    </div>
  );
}

export default App;
