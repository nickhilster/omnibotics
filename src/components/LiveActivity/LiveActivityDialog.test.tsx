import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { api } from "@/services/api";
import { LiveActivityDialog } from "./LiveActivityDialog";
import type { ActivitySnapshot } from "./types";

vi.mock("@/services/api", () => ({ api: vi.fn() }));

const snapshot: ActivitySnapshot = {
  collectedAtMs: 200_000,
  coverage: [{ agent: "Codex", status: "available", lastSeenMs: 190_000 },
    { agent: "Claude", status: "unavailable", lastSeenMs: null }],
  rows: [{
    key: "codex:a", sessionId: "a", agent: "Codex", title: "First", state: "Working",
    activity: "Thinking", timestampMs: 190_000, evidence: "Codex turn lifecycle",
    reason: "working", completionEventMs: null, project: "/alpha",
  }, {
    key: "claude:a", sessionId: "a", agent: "Claude", title: "Second", state: "Unconfirmed",
    activity: "No recent lifecycle signal", timestampMs: 100_000, evidence: "Claude response metadata",
    reason: "stale", completionEventMs: null, project: "/alpha",
  }, {
    key: "codex:b", sessionId: "b", agent: "Codex", title: "Third", state: "Recent",
    activity: "Recent activity", timestampMs: 180_000, evidence: "Codex turn lifecycle",
    reason: "unknown", completionEventMs: null, project: null,
  }],
};

describe("Live activity", () => {
  beforeAll(async () => { await i18n.changeLanguage("en"); });
  beforeEach(() => { vi.mocked(api).mockReset(); });
  it("shows evidence and groups sessions without issuing actions", async () => {
    vi.mocked(api).mockResolvedValue(snapshot);
    render(<LiveActivityDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Live activity" }));
    expect(await screen.findByText("Codex · First")).toBeInTheDocument();
    expect(screen.getByText(/Claude · unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Group by project" }));
    const group = screen.getByRole("heading", { name: "/alpha" }).closest("section")!;
    expect(within(group).getByText("Claude · Second")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Unknown project" })).toBeInTheDocument();
    expect(screen.getByText(/Evidence is stale/)).toBeInTheDocument();
    expect(vi.mocked(api).mock.calls.every(([command]) => command === "get_live_activity")).toBe(true);
  });
  it("reports a failed collection without showing stale results", async () => {
    vi.mocked(api).mockRejectedValue(new Error("unavailable"));
    render(<LiveActivityDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Live activity" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Activity could not be loaded");
  });
});
