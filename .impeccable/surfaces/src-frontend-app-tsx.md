---
version: 1
slug: "src-frontend-app-tsx"
primary_target: "src/frontend/App.tsx"
related_targets: []
---

# LEDroom desktop app

Scope: the whole Electron renderer (LED Show, Set Builder, Song Requests, settings, first launch). Mode: Operate. Audience: a DJ building shows at home on a desktop monitor; other DJs second. Every function and shortcut survives.

## Direction contract

- **THESIS:** A dense, quiet grey editor in the class of DaVinci Resolve and Ableton Live. It refuses the blue-on-navy dashboard look and rounded floating cards.
- **OWN-WORLD:** Mid-grey panels #2a2b2f split by dark one-pixel seams, sunken fields #1d1e21, orange #e8743b for the main action, curves and focus only. Roboto, 13 px base, 3 px corners. Light theme: the same system in light greys.
- **STORY:** The DJ sees the song, the lights and the region's settings at once, and edits on a timeline as wide as the window.
- **FIRST VIEWPORT:** Header with song, centred play and time, light output. Song list left, stage beside it. Timeline across the full width below, with the picked region's settings in its toolbar and lane names in a left column. Page tabs centred at the bottom.
- **FORM:** The category standard, chosen by the user on the decision page after two re-rolls ("professional yet simple"). seed:30b13914b53fe2fe
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
