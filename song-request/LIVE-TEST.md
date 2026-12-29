# Song requests: live test before a party

A full run takes about 20 minutes. Use two phones if you can: phone A and phone B.
At least one of them should be on mobile data, so the public address gets tested.
Tick each step. If a step fails, write down what you saw, the request number and the time, then go on.

## 0. Before you start

- [ ] rekordbox 7.2.20 is running with StemMixer, and the download folder is a StemMixer
      watch folder: `WATCH_FOLDER_1=<download folder>` and `IMPORT_PLAYLIST=Party Requests` in `.env`,
      then `powershell rekordbox\install.ps1` with rekordbox closed.
- [ ] The StemMixer log (`%LOCALAPPDATA%\StemMixer.log`) shows `requests: pipe \\.\pipe\StemMixerRequests ready`.
- [ ] rekordbox has a normal playlist named `Party Requests`. Empty it first, so you can see what this test adds.
- [ ] LEDroom is running, on the **Song Requests** tab.
- [ ] In the Settings card: the download folder exists, the public address is set
      (Tailscale Funnel), and **Show new requests over rekordbox** is on.

## 1. Server and the guest page

1. [ ] Click **Start**. Expected: a green **Running**, a public `https://` address and a `http://192.168…` address.
2. [ ] Phone A scans the QR code. Expected: the guest page opens with the A-Z library list.
3. [ ] Open the public address on phone A **without** the QR code, in a private tab.
       Expected: the page is locked and asks for the QR code.

## 2. Search your library

1. [ ] Type 1 letter. Expected: no search yet.
2. [ ] Type 2 or more letters of a song you own. Expected: results within about half a second,
       title and artist only (no key or BPM). Exact title matches come first.
3. [ ] Scroll to the bottom of a long result list. Expected: more results load.
4. [ ] Search for a song that is loaded on a deck and has played for 30 s with the fader up.
       Expected: it is not in the results (played tonight). An older search result for it now answers
       "The DJ already played that one tonight!".

## 3. A library pick (phone A)

1. [ ] Tap a song in the results. Expected: nothing is sent yet; a card with the song, **Send request**
       and **Back**. Tap **Back**: the list, at the same place. Tap the song again and send it.
       Expected on the phone: a confirmation, then the list at the same place.
2. [ ] Over rekordbox (also in full screen): a purple card with the song for about 8 s,
       then a "1 new request" pill that goes away after 1 minute.
3. [ ] LEDroom's list: the request with "Your library", its key and BPM.
4. [ ] rekordbox: the song is in `Party Requests` with its cues, only once, and **no** dialog popped up.
       LEDroom's log shows `[rekordbox] #<n> added to "Party Requests"`.

## 4. The same song again (phone B)

1. [ ] Phone B sends the same library song. Expected: "Already on the list!", still one request in LEDroom,
       and **no** new card over rekordbox.

## 5. Links (phone A or B)

Use songs you do **not** own, so they download.

1. [ ] A YouTube link. Expected: a preview with the title, then a card over rekordbox. LEDroom shows
       queued, then downloading, then done. The file is in the download folder and, within about
       10 s, the song lands in the collection and in `Party Requests` (rekordbox analyses it).
2. [ ] A Spotify track link. Expected: the same as YouTube, with the title known right away.
       The download is the song's extended mix when YouTube has one, else the version about as long
       as on Spotify; never a live, sped-up, slowed or nightcore version (unless the title says so).
3. [ ] An Apple Music link and a SoundCloud link: the same.
4. [ ] A Spotify **album** or **playlist** link. Expected: an error saying only song links work.
5. [ ] A link to a song you **own**. Expected: it becomes a library pick (no download, cues kept).
6. [ ] The same link from the other phone. Expected: "Already on the list!", not a second download.

## 6. Limits and pause

1. [ ] Send library picks from one phone until it is refused ("Library picks per guest / 15 min" in Settings, 1 by default).
       Expected: a message that says how many are allowed per guest every 15 minutes, and the other phone can still send.
       Links and library picks together count toward "Songs per guest / 15 min" (also 1 by default).
2. [ ] Turn on **Pause requests**. Expected: the guest page shows "Requests are paused",
       and searching or sending is refused. Turn it off again: everything works.

## 7. When rekordbox or LEDroom is closed

1. [ ] Close rekordbox. Send one YouTube link and wait until it is downloaded.
2. [ ] Start rekordbox again and wait about 30 s. Expected: the song lands in `Party Requests` by itself.
3. [ ] Quit and restart LEDroom with the server running. Expected: the list and
       "played tonight" marks are all still there, and phones keep working without scanning again.

## 8. The DJ list

1. [ ] Play a requested song for 30 s with the fader up. Expected: "Played tonight ✓" and it sinks to the bottom.
2. [ ] **Hide** a request. Expected: it leaves the list.

## 9. Clean up after the test

- [ ] Hide every test request in LEDroom.
- [ ] Remove the test songs from `Party Requests` in rekordbox, and from the collection
      the downloads you don't want to keep.
- [ ] Delete test downloads from the download folder.
- [ ] Optional: click **New** on the QR code card, so phones from the test are logged out.

## When something fails

- Log of LEDroom: the terminal LEDroom runs in (`[request]`, `[done]`, `[failed]` lines).
- Log of StemMixer: `%LOCALAPPDATA%\StemMixer.log` (watch folder and import lines).
