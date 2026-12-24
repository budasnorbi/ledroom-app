/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  stemMixer: {} as Record<string, unknown>,
  open: vi.fn()
}));

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    dependenciesStatus: {
      useQuery: () => ({ data: { tools: [], stemMixer: backend.stemMixer, binDir: "C:\\bin" } })
    },
    openStemMixerKit: { useMutation: () => ({ mutate: backend.open, error: null }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { StemMixerCheck } from "@render/components/setup/Dependencies";

const status = (over: Record<string, unknown>) => ({
  available: true,
  rekordbox: { path: "C:\\rekordbox 7.2.20", version: "7.2.20" },
  supported: true,
  requiredVersion: "7.2.20",
  installed: false,
  stale: false,
  installPath: "C:\\rekordbox 7.2.20",
  kit: null,
  ...over
});

describe("StemMixerCheck", () => {
  it("an installed LEDroom points at its StemMixer folder", async () => {
    backend.stemMixer = status({ kit: "C:\\LEDroom\\resources\\stemmixer" });
    render(<StemMixerCheck />);
    expect(screen.getByText(/double-click Install StemMixer/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /Open StemMixer folder/ }));
    expect(backend.open).toHaveBeenCalled();
  });

  it("in the repo it names the install script, without a folder button", () => {
    backend.stemMixer = status({});
    render(<StemMixerCheck />);
    expect(screen.getByText(/run rekordbox\/install\.ps1/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says when the rekordbox version is not supported", () => {
    backend.stemMixer = status({
      rekordbox: { path: "C:\\rekordbox 7.1.4", version: "7.1.4" },
      supported: false,
      kit: "C:\\kit"
    });
    render(<StemMixerCheck />);
    expect(screen.getByText(/7\.1\.4 found: LEDroom only works with 7\.2\.20/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
