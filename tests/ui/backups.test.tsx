/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  now: vi.fn(),
  restore: vi.fn(),
  restoreError: null as Error | null
}));

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    backupStatus: { useQuery: () => ({ data: backend.status }) },
    backupNow: { useMutation: () => ({ mutate: backend.now }) },
    restoreBackup: { useMutation: () => ({ mutate: backend.restore, error: backend.restoreError }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { Backups } from "@render/components/Backups";

const backup = { name: "2026-12-24T10-00-00-000Z", at: 1_798_000_000_000, songs: 82, sets: 1 };
beforeEach(() => {
  vi.clearAllMocks();
  backend.status = { backups: [backup], error: null, reopens: true };
  backend.restoreError = null;
});

describe("Backups", () => {
  it("restores the shows only, unless the DJ sets are ticked", async () => {
    render(<Backups />);
    expect(screen.getByText(/82 songs with a show, 1 DJ set$/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /^Restore the backup/ }));
    expect(backend.restore).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(backend.restore).toHaveBeenLastCalledWith({ name: backup.name, sets: false });

    await userEvent.click(screen.getByRole("button", { name: /^Restore the backup/ }));
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(backend.restore).toHaveBeenLastCalledWith({ name: backup.name, sets: true });
  });

  it("cancelled, it restores nothing", async () => {
    render(<Backups />);
    await userEvent.click(screen.getByRole("button", { name: /^Restore the backup/ }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(backend.restore).not.toHaveBeenCalled();
  });

  it("says when the last backup failed", () => {
    backend.status = { backups: [], error: "disk full", reopens: true };
    render(<Backups />);
    expect(screen.getByRole("alert").textContent).toContain("disk full");
  });

  it("a restore that failed is not called a failed backup", () => {
    backend.restoreError = new Error("No such backup");
    render(<Backups />);
    expect(screen.getByRole("alert").textContent).toBe(
      "The backup was not restored: No such backup"
    );
  });
});
