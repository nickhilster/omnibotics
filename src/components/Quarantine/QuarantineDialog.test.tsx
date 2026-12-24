/**
 * Quarantine view (OM-28): lists held items with age/source, restore goes
 * through the backend's receipt verification, and permanent deletion is a
 * separate two-step action — the purge command only fires after the
 * inline confirmation, always with confirm: true.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { api } from "@/services/api";
import { useAppStore } from "@/store/useAppStore";
import { QuarantineDialog } from "./QuarantineDialog";
import type { QuarantineItem } from "@/services/quarantine/quarantineApi";

vi.mock("@/services/api", () => ({ api: vi.fn() }));

const heldItem: QuarantineItem = {
  id: "item-1",
  taskId: "task-1",
  originalPath: "/home/u/.claude/projects/-repo/sess-1.jsonl",
  quarantinePath: "/data/quarantine/task-1/0-sess-1.jsonl",
  kind: "file",
  size: 2048,
  digest: "abcdef0123456789abcdef0123456789",
  source: "session-delete",
  provider: "claude",
  sessionPath: "/home/u/.claude/projects/-repo/sess-1.jsonl",
  quarantinedAtMs: Date.now() - 2 * 60 * 60 * 1000,
  status: "held",
  resolvedAtMs: null,
};

const initial = useAppStore.getState();

function mockApi(overrides: Record<string, unknown> = {}) {
  vi.mocked(api).mockImplementation(async (command: string) => {
    if (command === "list_quarantine_items") return overrides.list ?? [heldItem];
    if (command === "restore_quarantine_item") return { ...heldItem, status: "restored" };
    if (command === "purge_quarantine_item") return { ...heldItem, status: "purged" };
    throw new Error(`unexpected ${command}`);
  });
}

describe("QuarantineDialog (OM-28)", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  beforeEach(() => {
    vi.mocked(api).mockReset();
    useAppStore.setState({ ...initial, refreshAllConversations: vi.fn(async () => {}) });
  });

  it("lists held items with their source, age and digest prefix", async () => {
    mockApi();
    render(<QuarantineDialog open onOpenChange={vi.fn()} />);

    const list = await screen.findByTestId("quarantine-held-list");
    expect(within(list).getByText(heldItem.originalPath)).toBeInTheDocument();
    expect(within(list).getByText(/claude · session-delete · 2h ago/)).toBeInTheDocument();
    expect(within(list).getByText(/sha256 abcdef0123456789/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith("list_quarantine_items");
  });

  it("restores through the backend command and refreshes the list", async () => {
    mockApi({
      list: [heldItem],
    });
    let listCalls = 0;
    vi.mocked(api).mockImplementation(async (command: string) => {
      if (command === "list_quarantine_items") {
        listCalls += 1;
        return listCalls === 1 ? [heldItem] : [{ ...heldItem, status: "restored" }];
      }
      if (command === "restore_quarantine_item") return { ...heldItem, status: "restored" };
      throw new Error(`unexpected ${command}`);
    });
    render(<QuarantineDialog open onOpenChange={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith("restore_quarantine_item", { id: "item-1" }),
    );
    expect(await screen.findByText("restored")).toBeInTheDocument();
    expect(useAppStore.getState().refreshAllConversations).toHaveBeenCalled();
  });

  it("permanent deletion needs the separate confirmation step and sends confirm: true", async () => {
    mockApi();
    render(<QuarantineDialog open onOpenChange={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: /Delete permanently/ }));
    // The first click only opens the confirmation; nothing is purged yet.
    expect(api).not.toHaveBeenCalledWith("purge_quarantine_item", expect.anything());
    expect(await screen.findByText(/cannot be undone/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Permanently delete" }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith("purge_quarantine_item", { id: "item-1", confirm: true }),
    );
  });

  it("shows the empty state when nothing is held", async () => {
    mockApi({ list: [] });
    render(<QuarantineDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByText("Nothing is being held in quarantine.")).toBeInTheDocument();
  });
});
