/** @vitest-environment jsdom */
import {
  defaultStageSize,
  LayoutSplitter,
  MIN_TIMELINE_HEIGHT,
  MIN_TIMELINE_WIDTH
} from "@render/components/LayoutSplitter";
import { LoadError } from "@render/components/ui/loading";
import { Segmented } from "@render/components/ui/segmented";
import { lastPointerArea } from "@render/utils/pointer-area";
import { isTypingTarget } from "@render/utils/shortcut-target";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

describe("isTypingTarget (keys the app's shortcuts leave alone)", () => {
  const el = (html: string, selector: string) => {
    const { container } = render(<div dangerouslySetInnerHTML={{ __html: html }} />);
    return container.querySelector(selector);
  };

  it.each([
    ["a text field", "<input />", "input"],
    ["a select", "<select></select>", "select"],
    ["a textarea", "<textarea></textarea>", "textarea"],
    ["a slider thumb", '<span role="slider" tabindex="0"></span>', "span"],
    ["an option of a listbox", '<div role="listbox"><div id="o">x</div></div>', "#o"]
  ])("is %s", (_, html, selector) => {
    expect(isTypingTarget(el(html, selector))).toBe(true);
  });

  it("is anything inside an open dialog: its keys must not edit the show behind it", () => {
    const button = el('<div role="dialog"><button>Generate</button></div>', "button");
    expect(isTypingTarget(button)).toBe(true);
    expect(isTypingTarget(el('<div role="alertdialog"><p id="p">Sure?</p></div>', "#p"))).toBe(
      true
    );
  });

  it("is not a plain button or the page: shortcuts work after clicking around", () => {
    expect(isTypingTarget(el("<button>Play</button>", "button"))).toBe(false);
    expect(isTypingTarget(document.body)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(window)).toBe(false);
  });
});

describe("lastPointerArea", () => {
  it("stays on the stage while a dialog or message opened from it is used", () => {
    render(
      <>
        <div data-area="stage">stage</div>
        <div role="dialog">
          <button>Save</button>
        </div>
        <p>timeline</p>
      </>
    );
    fireEvent.pointerDown(screen.getByText("stage"));
    fireEvent.pointerDown(screen.getByText("Save"));
    expect(lastPointerArea()).toBe("stage");
    fireEvent.pointerDown(screen.getByText("timeline"));
    expect(lastPointerArea()).toBeNull();
  });
});

describe("LayoutSplitter", () => {
  const setup = (height = 300, total = 800) => {
    const onResize = vi.fn();
    const onDone = vi.fn();
    render(
      <LayoutSplitter size={height} total={() => total} onResize={onResize} onDone={onDone} />
    );
    return { bar: screen.getByRole("separator", { name: "Resize the stage" }), onDone, onResize };
  };

  it("is reachable by keyboard and says how tall the stage is", () => {
    const { bar } = setup(300);
    expect(bar).toHaveAttribute("tabindex", "0");
    expect(bar).toHaveAttribute("aria-valuenow", "300");
  });

  it("arrow up makes the stage taller, arrow down shorter, Shift in bigger steps", () => {
    const { bar, onDone } = setup(300);
    fireEvent.keyDown(bar, { key: "ArrowUp" });
    fireEvent.keyDown(bar, { key: "ArrowDown" });
    fireEvent.keyDown(bar, { key: "ArrowUp", shiftKey: true });
    expect(onDone.mock.calls.map(([h]) => h)).toEqual([316, 284, 364]);
  });

  it("starts from the height shown when the saved one doesn't fit the window", () => {
    const { bar, onDone } = setup(900, 800);
    fireEvent.keyDown(bar, { key: "ArrowDown" });
    expect(onDone).toHaveBeenLastCalledWith(800 - MIN_TIMELINE_HEIGHT - 16);
  });

  it("never squeezes the timeline out, nor the stage away", () => {
    const tall = setup(630, 800);
    fireEvent.keyDown(tall.bar, { key: "ArrowUp", shiftKey: true });
    expect(tall.onDone).toHaveBeenLastCalledWith(800 - MIN_TIMELINE_HEIGHT);
    cleanup();

    const short = setup(124, 800);
    fireEvent.keyDown(short.bar, { key: "ArrowDown" });
    expect(short.onDone).toHaveBeenLastCalledWith(120);
  });

  it("Home and a double-click go back to the default height", () => {
    const { bar, onDone } = setup(200, 2000);
    fireEvent.keyDown(bar, { key: "Home" });
    fireEvent.doubleClick(bar);
    expect(onDone.mock.calls).toEqual([
      [defaultStageSize("stacked")],
      [defaultStageSize("stacked")]
    ]);
  });

  it("gives the timeline more of a small window, a big one stays as it was", () => {
    const sizeIn = (width: number, height: number) => {
      vi.stubGlobal("innerWidth", width);
      vi.stubGlobal("innerHeight", height);
      return [defaultStageSize("stacked"), defaultStageSize("columns")];
    };
    expect(sizeIn(1920, 1080)).toEqual([416, 880]);
    expect(sizeIn(1440, 900)).toEqual([236, 662]);
    expect(sizeIn(1280, 680)[0]).toBe(200);
    vi.unstubAllGlobals();
  });

  it("leaves other keys to the app's shortcuts", () => {
    const { bar, onDone } = setup();
    const space = fireEvent.keyDown(bar, { key: " " });
    fireEvent.keyDown(bar, { key: "ArrowLeft" });
    expect(onDone).not.toHaveBeenCalled();
    // not prevented: Space still reaches the player
    expect(space).toBe(true);
  });

  describe("in columns (stage on the right)", () => {
    const setupColumns = (width = 800, total = 2000) => {
      const onDone = vi.fn();
      render(
        <LayoutSplitter
          layout="columns"
          size={width}
          total={() => total}
          onResize={vi.fn()}
          onDone={onDone}
        />
      );
      return { bar: screen.getByRole("separator", { name: "Resize the stage" }), onDone };
    };

    it("is a vertical bar: arrow left widens the stage, right narrows it, up/down do nothing", () => {
      const { bar, onDone } = setupColumns(800);
      expect(bar).toHaveAttribute("aria-orientation", "vertical");
      fireEvent.keyDown(bar, { key: "ArrowLeft" });
      fireEvent.keyDown(bar, { key: "ArrowRight", shiftKey: true });
      fireEvent.keyDown(bar, { key: "ArrowUp" });
      expect(onDone.mock.calls.map(([w]) => w)).toEqual([816, 736]);
    });

    it("keeps the timeline wide enough, and Home goes back to the default width", () => {
      const { bar, onDone } = setupColumns(1400, 2000);
      fireEvent.keyDown(bar, { key: "ArrowLeft", shiftKey: true });
      expect(onDone).toHaveBeenLastCalledWith(2000 - MIN_TIMELINE_WIDTH);
      fireEvent.keyDown(bar, { key: "Home" });
      expect(onDone).toHaveBeenLastCalledWith(defaultStageSize("columns"));
    });
  });
});

describe("LoadError", () => {
  it("announces what failed and why", () => {
    render(<LoadError title="Could not load the audio" detail="File not found" />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Could not load the audio");
    expect(alert).toHaveTextContent("File not found");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    // an error, not a loading state: no spinner that never ends
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("offers another try when one may help", async () => {
    const onRetry = vi.fn();
    render(<LoadError title="Could not open this song" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("Segmented", () => {
  it("names its group for screen readers", () => {
    render(
      <Segmented
        aria-label="Preview"
        value="off"
        onChange={() => {}}
        options={[
          { value: "off", label: "Off" },
          { value: "strip", label: "App + Strip" }
        ]}
      />
    );
    expect(screen.getByRole("radiogroup", { name: "Preview" })).toBeInTheDocument();
  });
});
