---
name: LEDroom
description: A dense, quiet grey editor for LED light shows, DJ sets and song requests
colors:
  primary: "#e8743b"
  primary-foreground: "#1a1310"
  panel: "#2a2b2f"
  seam: "#17181a"
  field: "#1d1e21"
  raised: "#3a3b40"
  picked: "#4a4c52"
  text: "#dfdfe1"
  text-muted: "#a3a4a9"
  stage: "#0f1012"
  destructive: "#f26d6d"
  warning: "#f0c244"
  success: "#4fb878"
  light-primary: "#b34a12"
  light-panel: "#eff0f1"
  light-seam: "#c3c5c9"
  light-field: "#ffffff"
  light-raised: "#dcdde0"
  light-picked: "#c6c8cc"
  light-text: "#1c1d20"
  light-text-muted: "#55575d"
typography:
  body:
    fontFamily: "Roboto, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 400
rounded:
  sm: "2px"
  md: "3px"
  lg: "4px"
  xl: "5px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.lg}"
    height: "32px"
  button-outline:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    height: "32px"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
---

# Design System: LEDroom

## Overview

**Creative North Star: "The Edit Suite"**

LEDroom looks like the tools a DJ already trusts: DaVinci Resolve, Ableton Live. Flat grey panels meet at one-pixel seams, controls are small and dense, and the only strong colors on screen are the lights themselves. Professional, yet simple.

**Key Characteristics:**

- Neutral greys without a tint; the show's colors carry the color.
- One orange, for the main action, curves and focus.
- Panels fill the window edge to edge; nothing floats.
- The timeline is as wide as the window.

## Colors

Token values live in `src/frontend/style.css`, dark and light; the frontmatter lists the dark ones, and the light ones with the prefix `light-`.

- **Primary:** the main action of a view, curves, focus rings. Nothing decorative.
- **Picked:** the chosen tab, row or toggle.
- **Field:** text fields and selects, sunk below their panel in the dark theme.
- **Stage:** near black in both themes, so LED colors read as they are.

**The Orange Rule.** A view has one filled orange button. A picked state is grey, never orange.

**The True Light Rule.** A region on the timeline wears the brightest color its LEDs show, not a color for its effect.

## Typography

**Body Font:** Roboto (bundled, latin and latin-ext), 13 px. Hierarchy comes from weight and from the muted text color, not from size. The playing time in the header is the only large text.

## Layout

- **LED Show:** header (song, play and time, light output); song list and stage side by side; a drag bar; the timeline across the full width, with the picked region's settings in its toolbar. Lane names and values stand in a 124 px column left of the timeline.
- **Set Builder and Song Requests:** two columns of panels split by seams.
- **Settings:** opened by the gear, over the open page; a list of parts on the left, one part at a time on the right, 672 px wide at most.
- Page tabs are centred at the bottom of the window.
- Below 400 px the timeline does not shrink; it scrolls.

## Elevation & Depth

Flat. Depth is tonal: field, panel, raised, picked. Only popovers, menus and dialogs carry a shadow, and nothing blurs what is behind it.

## Shapes

Corners of 2 to 5 px. Only the play buttons are round. Region name strips are 20 px high with a 3 px line in the region's color under them.

## Components

- **Buttons:** filled orange for the main action, outline for tools, ghost for icon buttons in rows.
- **Segmented:** a sunken track, the picked segment raised in grey. Used for pages, light output and Plan / 3D.
- **Inputs, selects, sliders:** the shadcn / Radix components in `src/frontend/components/ui`; no native select, range, number or confirm.
- **Region:** name strip, color line, tinted body. Selected: the strip fills with the region's color and the region gets a ring.
- **Curve lane:** name, value and help in the left column; the lane itself holds only the curve.

## Do's and Don'ts

### Do:

- **Do** read colors from the tokens, also for canvas drawing (`readThemeColors()`).
- **Do** check both themes and a 1280 × 760 window.
- **Do** say a state in words or shape as well as in color.

### Don't:

- **Don't** put panels in cards, or cards in panels.
- **Don't** use uppercase tracked headings.
- **Don't** tint the greys or color a control only to decorate it.
