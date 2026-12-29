/** @vitest-environment jsdom */
import { ArrangementOkButton } from "@render/components/ArrangementOkButton";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

const make = vi.hoisted(() => vi.fn(async () => undefined));
const update = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ enabled: true, missing: null as string | null }));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    plugins: { useQuery: () => ({ data: [{ id: "show-generator", ...state }] }) },
    showFromArrangement: { useMutation: () => ({ mutateAsync: make }) },
    updateSongSettings: { useMutation: () => ({ mutate: update }) },
    useUtils: () => ({ songSettings: { setData: vi.fn() } })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
afterEach(cleanup);

it("makes the show; where the generator can't, only ends the check", async () => {
  const press = async () => {
    render(<ArrangementOkButton songId="s" />);
    await userEvent.click(screen.getByRole("button", { name: "Arrangement OK" }));
    cleanup();
  };
  await press();
  expect(make).toHaveBeenCalledWith({ songId: "s" });
  expect(update).not.toHaveBeenCalled();
  state.missing = "Not possible on this computer";
  await press();
  Object.assign(state, { enabled: false, missing: null });
  await press();
  expect(make).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalledWith({ songId: "s", arrangementOk: true });
});
