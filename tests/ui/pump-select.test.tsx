/** @vitest-environment jsdom */
import type { WledEffect } from "@backend/nest/features/led/led.types";
import { PumpSelect } from "@render/components/PumpSelect";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const effect = { fx: 1, col: [] } as unknown as WledEffect;
const option = (name: string) => screen.getByRole("option", { name }) as HTMLOptionElement;

describe("PumpSelect", () => {
  beforeEach(() => useWavesurferStore.getState().setSongAudio(null));

  it("says when the song has no audio levels and offers nothing to pump with", () => {
    render(<PumpSelect effect={effect} onChange={() => {}} />);
    expect(screen.getByRole("combobox", { name: "Pump with" })).toHaveAttribute(
      "title",
      expect.stringMatching(/no audio levels yet/)
    );
    expect(option("Kick (no audio)").disabled).toBe(true);
    expect(option("Off").disabled).toBe(false);
  });

  it("offers the signals the song has levels for", async () => {
    useWavesurferStore.getState().setSongAudio({ kick: new Uint8Array([0, 255]) });
    const onChange = vi.fn();
    render(<PumpSelect effect={effect} onChange={onChange} />);
    expect(option("Kick").disabled).toBe(false);
    expect(option("Bass (no audio)").disabled).toBe(true);
    await userEvent.selectOptions(screen.getByRole("combobox"), "kick");
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: { bri: { signal: "kick", amount: 1, floor: 0.15 }, releaseMs: 120 }
      })
    );
  });

  it("keeps a chosen signal selectable while its audio is missing", () => {
    const chosen = {
      ...effect,
      audio: { bri: { signal: "bass", amount: 1, floor: 0.15 } }
    } as WledEffect;
    render(<PumpSelect effect={chosen} onChange={() => {}} />);
    expect(screen.getByRole("combobox")).toHaveValue("bass");
    expect(option("Bass (no audio)").disabled).toBe(false);
  });
});
