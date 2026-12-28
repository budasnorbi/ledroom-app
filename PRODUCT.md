# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A DJ who plans light shows and DJ sets at home, on a desktop monitor, in long editing sessions. This is the situation the interface is tuned for. The primary user is LEDroom's author, an expert; other DJs can install it too and must find their way without help.

Secondary situation: the same app runs live on a laptop beside rekordbox (DJ mode).

Party guests use a separate phone page (`song-request/web`), which has its own design.

## Product Purpose

LEDroom makes LED strips play a planned light show in time with the music, for songs from the DJ's own rekordbox collection. Success is a show that is quick to build on the timeline and plays exactly in time.

## Positioning

The lights follow rekordbox itself: its beat grid and phrases while a show is built, and both decks (fader, EQ, Color FX, position) while it plays live.

## Operating Context

- An Electron desktop app for Windows, macOS and Linux, used beside rekordbox 7.2.20.
- **LED Show**: pick a song, lay out regions on its waveform, choose looks from the effect bank, preview on the stage, play out to WLED strips.
- **Set Builder**: build sets from the collection with recommendations by Camelot key, BPM and energy; export back to rekordbox.
- **Song Requests**: a guest page behind a QR code; requested songs go into rekordbox.
- **DJ mode**: the rekordbox decks drive the lights instead of the in-app player.

## Capabilities and Constraints

- Every function and keyboard shortcut survives a redesign. Layout, toolbars and panels may move.
- Light and dark themes both exist and stay.
- Inputs are shadcn-style components on Radix (`src/frontend/components/ui`), never native selects, ranges, number inputs or confirm dialogs.
- Waveform, timeline and stage are drawn on canvas (wavesurfer, Konva, three) and read their colors from CSS variables.
- Terminology: show, region, look, effect bank, strip, stage, phrase, deck, set.

## Brand Commitments

The name is LEDroom, with an existing app icon. No other visual commitments.

## Evidence on Hand

Real data comes from the user's rekordbox library. It is private: screenshots of it are not published.

## Product Principles

1. The music comes first: song, waveform and position are always readable.
2. The lights are the only thing allowed to be colorful for its own sake; interface color carries meaning.
3. Fast for the expert, findable for the next DJ.
4. State is never a guess: what plays, what is connected and what is sent to the strips is visible.
