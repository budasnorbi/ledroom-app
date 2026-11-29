/** @vitest-environment jsdom */
import { CurveHelp } from "@render/components/CurveHelp";
import { EqualizerLoader, WaveformSkeleton } from "@render/components/ui/loading";
import { Segmented } from "@render/components/ui/segmented";
import { Switch } from "@render/components/ui/switch";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

describe("loading indicators", () => {
  it("EqualizerLoader is a status with its bars", () => {
    render(<EqualizerLoader bars={3} />);
    const status = screen.getByRole("status", { name: "Loading" });
    expect(status.children).toHaveLength(3);
  });

  it("WaveformSkeleton shows what is loading and how far", () => {
    render(<WaveformSkeleton label="Decoding audio" percent={41.6} />);
    expect(screen.getByText("Decoding audio 42 %")).toBeInTheDocument();
  });

  it("WaveformSkeleton without a percentage has no progress text", () => {
    render(<WaveformSkeleton label="Loading song" />);
    expect(screen.getByText("Loading song")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });
});

describe("Switch", () => {
  it("reports the toggled value", async () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="Loop" />);
    const sw = screen.getByRole("switch");
    expect(sw).toHaveAttribute("aria-checked", "false");
    await userEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("toggles from its label", async () => {
    const Harness = () => {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onChange={setOn} label="Loop" />;
    };
    render(<Harness />);
    await userEvent.click(screen.getByText("Loop"));
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });
});

describe("Segmented", () => {
  it("marks the chosen option and reports a new one", async () => {
    const onChange = vi.fn();
    render(
      <Segmented
        value="light"
        onChange={onChange}
        options={[
          { value: "system", label: "System" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" }
        ]}
      />
    );
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "false");
    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(onChange).toHaveBeenCalledWith("dark");
  });
});

describe("CurveHelp", () => {
  it("opens the editing shortcuts", async () => {
    render(<CurveHelp />);
    expect(screen.queryByText("Editing")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTitle("Editing help"));
    expect(screen.getByText("Editing")).toBeInTheDocument();
    expect(screen.getByText("Delete the selected regions")).toBeInTheDocument();
  });
});
