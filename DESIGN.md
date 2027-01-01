---
name: LEDroom
description: A friendly, rounded editor for LED light shows, DJ sets and song requests
colors:
  primary: "#ff9263"
  primary-foreground: "#34150a"
  window: "#1c1826"
  panel: "#2a2538"
  seam: "#3a334d"
  field: "#201b2c"
  raised: "#3c3552"
  picked: "#4d4273"
  text: "#f0ecf8"
  text-muted: "#bfb6d3"
  stage: "#0f1012"
  destructive: "#ff8a8a"
  warning: "#ffd166"
  success: "#6fd69a"
  light-primary: "#c04a17"
  light-window: "#e8e2f3"
  light-panel: "#fdfcff"
  light-seam: "#e4ddf0"
  light-field: "#f7f4fc"
  light-raised: "#efeaf8"
  light-picked: "#dacdf5"
  light-text: "#2e2740"
  light-text-muted: "#574d70"
typography:
  body:
    fontFamily: "Nunito, Segoe UI, sans-serif"
    fontSize: "14px"
    fontWeight: 500
rounded:
  sm: "6px"
  md: "9px"
  lg: "12px"
  xl: "18px"
  full: "9999px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.full}"
    height: "32px"
  button-outline:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.full}"
    height: "32px"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
---

# Design System: LEDroom

## Overview

**Creative North Star: "The Friendly Booth"**

LEDroom should feel welcoming, not like professional studio software: rounded panels on a soft plum window, pill-shaped buttons, a round typeface. It stays dense enough for a DJ to work fast, and the strongest colors on screen are still the lights themselves.

**Key Characteristics:**

- Plum (dark) and lilac (light) surfaces; the show's colors carry the strong color.
- One warm orange, for the main action, curves, slider fills and focus.
- Panels are rounded and stand 8 px apart on the window color.
- The timeline is as wide as the window.

## Colors

Token values live in `src/frontend/style.css`, dark and light; the frontmatter lists the dark ones, and the light ones with the prefix `light-`.

- **Primary:** the main action of a view, curves, focus rings. Nothing decorative.
- **Picked:** the chosen tab, row or toggle.
- **Field:** text fields and selects, sunk below their panel in the dark theme.
- **Stage:** neutral near black in both themes, so LED colors read as they are.

**The Orange Rule.** A view has one filled orange button. A picked state is lilac, never orange.

**The True Light Rule.** A region on the timeline wears the brightest color its LEDs show, not a color for its effect.

## Typography

**Body Font:** Nunito (bundled, latin and latin-ext), 14 px. It is a light face, so each weight is one step heavier (normal is 500). Hierarchy comes from weight and from the muted text color, not from size. The playing time in the header is the only large text.

## Layout

- **LED Show:** header (song, play and time, light output); song list and stage side by side; a drag bar; the timeline across the full width, with the picked region's settings in its toolbar. Lane names and values stand in a 140 px column left of the timeline.
- **Set Builder and Song Requests:** two columns of panels, 8 px apart.
- **Settings:** opened by the gear, over the open page; a list of parts on the left, one part at a time on the right, 672 px wide at most.
- Page tabs are in the top bar, beside the name.
- Below 400 px the timeline does not shrink; it scrolls.

Panel content starts 12 px from the panel's edge (`px-3`), also in toolbars and lists; Settings pages use 24 px. Controls in one row have one height.

## Elevation & Depth

Flat. Depth is tonal: field, window, panel, raised, picked. Only popovers, menus and dialogs carry a shadow, and nothing blurs what is behind it.

## Shapes

Panels have 18 px corners, fields 12 px; buttons, tabs and toggles are pills. Regions on the timeline keep square corners, because their edges mark exact times. Region name strips are 20 px high with a 3 px line in the region's color under them.

## Components

- **Buttons:** filled orange for the main action, outline for tools, ghost for icon buttons in rows.
- **Segmented:** a sunken track, the picked segment a lilac pill. Used for pages, light output and Plan / 3D.
- **Inputs, selects, sliders:** the shadcn / Radix components in `src/frontend/components/ui`; no native select, range, number or confirm.
- **Region:** name strip, color line, tinted body. Selected: the strip fills with the region's color and the region gets a ring.
- **Curve lane:** name, value and help in the left column; the lane itself holds only the curve.

## Do's and Don'ts

### Do:

- **Do** read colors from the tokens, also for canvas drawing (`readThemeColors()`).
- **Do** check both themes and a 1280 × 760 window.
- **Do** say a state in words or shape as well as in color.

### Don't:

- **Don't** put a card inside a panel.
- **Don't** use uppercase tracked headings.
- **Don't** tint the stage, or color a control only to decorate it.
