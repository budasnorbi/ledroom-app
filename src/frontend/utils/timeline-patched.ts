/**
 * The Timeline plugin adds timestamps and notches under the waveform.
 */

import BasePlugin, { BasePluginEvents } from "wavesurfer.js/dist/base-plugin.js";
import createElement from "wavesurfer.js/dist/dom.js";
import { effect } from "wavesurfer.js/dist/reactive/store.js";

export type TimelinePluginOptions = {
  /** The height of the timeline in pixels, defaults to 20 */
  height?: number;
  /** HTML element or selector for a timeline container, defaults to wavesufer's container */
  container?: HTMLElement | string;
  /** Pass 'beforebegin' to insert the timeline on top of the waveform */
  insertPosition?: InsertPosition;
  /** The duration of the timeline in seconds, defaults to wavesurfer's duration */
  duration?: number;
  /** Interval between ticks in seconds */
  timeInterval?: number;
  /** Interval between numeric labels in seconds */
  primaryLabelInterval?: number;
  /** Interval between secondary numeric labels in seconds */
  secondaryLabelInterval?: number;
  /** Interval between numeric labels in timeIntervals (i.e notch count) */
  primaryLabelSpacing?: number;
  /** Interval between secondary numeric labels  in timeIntervals (i.e notch count) */
  secondaryLabelSpacing?: number;
  /** offset in seconds for the numeric labels */
  timeOffset?: number;
  /** Custom inline style to apply to the container */
  style?: Partial<CSSStyleDeclaration> | string;
  /** Turn the time into a suitable label for the time. */
  formatTimeCallback?: (seconds: number) => string;
  /** Opacity of the secondary labels, defaults to 0.25 */
  secondaryLabelOpacity?: number;
  primaryColor?: string;
  secondaryColor?: string;
  /**
   * Explicit notch positions in seconds (e.g. an analysed beat grid with tempo changes).
   * When set, replaces the evenly spaced `timeInterval` notches and ignores `timeOffset`.
   */
  ticks?: { time: number; primary: boolean }[];
};

const defaultOptions = {
  height: 20,
  timeOffset: 0,
  formatTimeCallback: (seconds: number) => {
    if (seconds / 60 > 1) {
      // calculate minutes and seconds from seconds count
      const minutes = Math.floor(seconds / 60);
      seconds = Math.round(seconds % 60);
      const paddedSeconds = `${seconds < 10 ? "0" : ""}${seconds}`;
      return `${minutes}:${paddedSeconds}`;
    }
    const rounded = Math.round(seconds * 1000) / 1000;
    return `${rounded}`;
  }
};

export type TimelinePluginEvents = BasePluginEvents & {
  ready: [];
};

class TimelinePlugin extends BasePlugin<TimelinePluginEvents, TimelinePluginOptions> {
  private timelineWrapper: HTMLElement;
  protected options: TimelinePluginOptions & typeof defaultOptions;
  private notchElements: Map<HTMLElement, { start: number; width: number; wasVisible: boolean }> =
    new Map();
  private currentTimeline: HTMLElement | null = null;

  constructor(options?: TimelinePluginOptions) {
    super(options || {});

    this.options = Object.assign({}, defaultOptions, options);
    this.timelineWrapper = this.initTimelineWrapper();
  }

  public static create(options?: TimelinePluginOptions) {
    return new TimelinePlugin(options);
  }

  public setOptions(options: Partial<TimelinePluginOptions>) {
    Object.assign(this.options, options);
    // Wavesurfer redraws the timeline during a zoom *before* emitting "zoom", so colors set
    // from a zoom handler would only show on the next redraw (one zoom step late). Recolor
    // the existing notches right away instead.
    if (options.primaryColor || options.secondaryColor) {
      this.notchElements.forEach((_data, notch) => {
        const part = notch.getAttribute("part") ?? "";
        notch.style.color = part.includes("timeline-notch-primary")
          ? (this.options.primaryColor ?? "#E8761A")
          : (this.options.secondaryColor ?? "rgba(45, 52, 54, 1)");
      });
    }
  }

  /** Called by wavesurfer, don't call manually */
  onInit() {
    if (!this.wavesurfer) {
      throw Error("WaveSurfer is not initialized");
    }

    let container = this.wavesurfer.getWrapper();
    if (this.options.container instanceof HTMLElement) {
      container = this.options.container;
    } else if (typeof this.options.container === "string") {
      const el = document.querySelector(this.options.container);
      if (!el) throw Error(`No Timeline container found matching ${this.options.container}`);
      container = el as HTMLElement;
    }

    if (this.options.insertPosition) {
      (container.firstElementChild || container).insertAdjacentElement(
        this.options.insertPosition,
        this.timelineWrapper
      );
    } else {
      container.appendChild(this.timelineWrapper);
    }

    // Get reactive state
    const state = this.wavesurfer.getState();

    // React to duration changes and redraw events to initialize timeline
    this.subscriptions.push(
      effect(() => {
        const duration = state.duration.value;
        if (duration > 0 || this.options.duration) {
          this.initTimeline();
        }
      }, [state.duration])
    );

    this.subscriptions.push(this.wavesurfer.on("redraw", () => this.initTimeline()));

    // Add single scroll listener for all notches (register once, not on every redraw)
    this.subscriptions.push(
      this.wavesurfer.on("scroll", (_start, _end, scrollLeft, scrollRight) => {
        if (this.currentTimeline) {
          this.updateVisibleNotches(scrollLeft, scrollRight, this.currentTimeline);
        }
      })
    );

    if (this.wavesurfer?.getDuration() || this.options.duration) {
      this.initTimeline();
    }
  }

  /** Unmount */
  public destroy() {
    this.timelineWrapper.remove();
    super.destroy();
  }

  private initTimelineWrapper(): HTMLElement {
    return createElement("div", { part: "timeline-wrapper", style: { pointerEvents: "none" } });
  }

  // Return how many seconds should be between each notch
  private defaultTimeInterval(pxPerSec: number): number {
    if (pxPerSec >= 25) {
      return 1;
    } else if (pxPerSec * 5 >= 25) {
      return 5;
    } else if (pxPerSec * 15 >= 25) {
      return 15;
    }
    return Math.ceil(0.5 / pxPerSec) * 60;
  }

  private virtualAppend(start: number, container: HTMLElement, element: HTMLElement) {
    // Store notch metadata for batch updates
    this.notchElements.set(element, {
      start,
      width: element.clientWidth,
      wasVisible: false
    });

    // Initial render check
    if (!this.wavesurfer) return;
    const scrollLeft = this.wavesurfer.getScroll();
    const scrollRight = scrollLeft + this.wavesurfer.getWidth();

    const notchData = this.notchElements.get(element)!;
    const isVisible = start >= scrollLeft && start + notchData.width < scrollRight;
    notchData.wasVisible = isVisible;

    if (isVisible) {
      container.appendChild(element);
    }
  }

  private updateVisibleNotches(scrollLeft: number, scrollRight: number, container: HTMLElement) {
    this.notchElements.forEach((notchData, element) => {
      const isVisible =
        notchData.start >= scrollLeft && notchData.start + notchData.width < scrollRight;

      if (isVisible === notchData.wasVisible) return;
      notchData.wasVisible = isVisible;

      if (isVisible) {
        container.appendChild(element);
      } else {
        element.remove();
      }
    });
  }

  private initTimeline() {
    this.notchElements.clear();

    const duration = this.wavesurfer?.getDuration() ?? this.options.duration ?? 0;
    const pxPerSec =
      (this.wavesurfer?.getWrapper().scrollWidth || this.timelineWrapper.scrollWidth) / duration;
    const timeInterval = this.options.timeInterval ?? this.defaultTimeInterval(pxPerSec);
    const isTop = this.options.insertPosition === "beforebegin";

    const timeline = createElement("div", {
      style: {
        height: `${this.options.height}px`,
        overflow: "hidden",
        fontSize: `${this.options.height / 2}px`,
        whiteSpace: "nowrap",
        ...(isTop
          ? { position: "absolute", top: "0", left: "0", right: "0", zIndex: "2" }
          : { position: "relative" })
      }
    });

    timeline.setAttribute("part", "timeline");

    if (typeof this.options.style === "string") {
      timeline.setAttribute("style", timeline.getAttribute("style") + this.options.style);
    } else if (typeof this.options.style === "object") {
      Object.assign(timeline.style, this.options.style);
    }

    const notchEl = createElement("div", {
      style: {
        width: "0",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: isTop ? "flex-start" : "flex-end",
        top: isTop ? "0" : "auto",
        bottom: isTop ? "auto" : "0",
        overflow: "visible",
        borderLeft: "1px solid currentColor",
        opacity: "1",
        position: "absolute",
        zIndex: "1"
      }
    });

    const addNotch = (time: number, isBar: boolean) => {
      const notch = notchEl.cloneNode() as HTMLElement;

      notch.style.color = isBar
        ? (this.options.primaryColor ?? "#E8761A")
        : (this.options.secondaryColor ?? "rgba(45, 52, 54, 1)");

      notch.textContent = this.options.formatTimeCallback(time);

      const mode = isBar ? "primary" : "secondary";
      notch.setAttribute("part", `timeline-notch timeline-notch-${mode}`);

      const offset = time * pxPerSec;
      notch.style.left = `${offset}px`;
      this.virtualAppend(offset, timeline, notch);
    };

    if (this.options.ticks) {
      for (const tick of this.options.ticks) {
        if (tick.time >= 0 && tick.time < duration) addNotch(tick.time, tick.primary);
      }
    } else {
      for (let i = 0, notches = 0; i < duration; i += timeInterval, notches++) {
        addNotch(i + this.options.timeOffset, notches % 4 === 0);
      }
    }

    this.timelineWrapper.innerHTML = "";
    this.timelineWrapper.appendChild(timeline);
    this.currentTimeline = timeline;

    this.emit("ready");
  }
}

export default TimelinePlugin;
