/** @vitest-environment jsdom */
import { keepListKeys, TRACK_LIST_ATTR } from "@render/utils/list-nav";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("keepListKeys (↑ / ↓ stay with the last track list)", () => {
  let stop: () => void;
  let list: HTMLElement;
  let received: string[];

  const el = (html: string) => {
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    document.body.append(wrap);
    return wrap.firstElementChild as HTMLElement;
  };
  const press = (target: HTMLElement, key: string, mods: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
    target.dispatchEvent(e);
    return e;
  };

  beforeEach(() => {
    stop = keepListKeys();
    received = [];
    list = el(`<div role="listbox" tabindex="0" ${TRACK_LIST_ATTR}></div>`);
    list.addEventListener("keydown", (e) => received.push(e.key));
  });
  afterEach(() => {
    stop();
    document.body.innerHTML = "";
  });

  it("sends the arrows to the last list after a click moved focus to a button", () => {
    list.focus();
    const cue = el(`<button>2 · B</button>`);
    cue.focus();
    const e = press(cue, "ArrowDown");
    expect(received).toEqual(["ArrowDown"]);
    expect(document.activeElement).toBe(list); // further keys go straight to the list
    expect(e.defaultPrevented).toBe(true); // the page doesn't scroll as well
    press(document.activeElement as HTMLElement, "ArrowUp");
    expect(received).toEqual(["ArrowDown", "ArrowUp"]); // once, not twice
  });

  it("also with nothing focused (the button lost focus, the body has it)", () => {
    list.focus();
    list.blur();
    press(document.body, "PageDown");
    expect(received).toEqual(["PageDown"]);
  });

  it("leaves keys to controls that use them, and other keys alone", () => {
    list.focus();
    for (const html of [
      `<input />`,
      `<div role="slider" tabindex="0"></div>`,
      `<div role="radiogroup"><button role="radio">BPM</button></div>`,
      `<div role="dialog"><button>OK</button></div>`
    ]) {
      const control = el(html);
      const target = (control.querySelector("button") ?? control) as HTMLElement;
      target.focus();
      press(target, "ArrowDown");
    }
    const button = el(`<button>x</button>`);
    button.focus();
    press(button, "Enter");
    press(button, "ArrowDown", { ctrlKey: true });
    expect(received).toEqual([]);
  });

  it("does nothing before a list was used, or once it is gone", () => {
    const button = el(`<button>x</button>`);
    button.focus();
    press(button, "ArrowDown");
    list.focus();
    list.remove();
    button.focus();
    press(button, "ArrowDown");
    expect(received).toEqual([]);
  });

  it("stops after cleanup", () => {
    list.focus();
    stop();
    const button = el(`<button>x</button>`);
    button.focus();
    press(button, "ArrowDown");
    expect(received).toEqual([]);
    stop = vi.fn();
  });
});
