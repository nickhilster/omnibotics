import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import { setActivityNotificationSetting, useActivityNotifications } from "./notifications";
import type { ActivitySnapshot } from "./types";

vi.mock("@/services/api", () => ({ api: vi.fn() }));
vi.mock("@/utils/platform", () => ({ isTauri: () => true, isMainWindow: () => true }));

function snapshot(at: number, reason: "completed" | "stale" = "completed"): ActivitySnapshot {
  return {
    collectedAtMs: at + 1000, coverage: [],
    rows: [{ key: "a", sessionId: "a", agent: "Codex", title: "A", state: "Ended",
      activity: "Last turn ended", evidence: "Codex turn lifecycle", timestampMs: at,
      completionEventMs: at, reason, project: null }],
  };
}

describe("local activity notifications", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    vi.mocked(api).mockReset();
  });
  afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

  it("defaults off, baselines on enable, deduplicates and honors quiet mode", async () => {
    let current = snapshot(100_000);
    vi.mocked(api).mockImplementation(async (command) =>
      command === "get_live_activity" ? current : undefined);
    const { unmount } = renderHook(() => useActivityNotifications());
    expect(api).not.toHaveBeenCalled();
    await act(async () => { setActivityNotificationSetting(1, true); });
    const notifications = () => vi.mocked(api).mock.calls.filter(([command]) => command === "notify_session_completed");
    expect(notifications()).toHaveLength(0);
    current = snapshot(110_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(notifications()).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(notifications()).toHaveLength(1);
    current = snapshot(120_000, "stale");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(notifications()).toHaveLength(1);
    await act(async () => { setActivityNotificationSetting(2, true); });
    const calls = vi.mocked(api).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api).toHaveBeenCalledTimes(calls);
    expect(localStorage.getItem("omnibotics.activityNotifications")).toBe("3");
    unmount();
  });

  it("delivers only observed Claude transitions and never passes session content", async () => {
    const current = snapshot(100_000);
    const row = current.rows[0];
    row.agent = "Claude";
    row.providerActivity = "active";
    row.reason = "working";
    vi.mocked(api).mockImplementation(async (command) =>
      command === "get_live_activity" ? current : undefined);
    const { unmount } = renderHook(() => useActivityNotifications());
    await act(async () => { setActivityNotificationSetting(1, true); });
    row.providerActivity = "attention";
    row.reason = "approval";
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(vi.mocked(api).mock.calls.filter(([command]) => command === "notify_session_attention"))
      .toEqual([["notify_session_attention"]]);
    row.providerActivity = "completed";
    row.reason = "completed";
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(vi.mocked(api).mock.calls.filter(([command]) => command === "notify_session_completed"))
      .toEqual([["notify_session_completed"]]);
    unmount();
  });

  it("restores quiet mode and baselines after a restart", async () => {
    localStorage.setItem("omnibotics.activityNotifications", "3");
    vi.mocked(api).mockResolvedValue(snapshot(100_000));
    const first = renderHook(() => useActivityNotifications());
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(api).not.toHaveBeenCalled();
    first.unmount();
    const second = renderHook(() => useActivityNotifications());
    expect(api).not.toHaveBeenCalled();
    await act(async () => { setActivityNotificationSetting(2, false); });
    expect(vi.mocked(api).mock.calls.map(([command]) => command)).toEqual(["get_live_activity"]);
    second.unmount();
  });

  it("deduplicates Codex approval events without sending their contents", async () => {
    const current = snapshot(100_000);
    vi.mocked(api).mockImplementation(async (command) =>
      command === "get_live_activity" ? current : undefined);
    const { unmount } = renderHook(() => useActivityNotifications());
    await act(async () => { setActivityNotificationSetting(1, true); });
    Object.assign(current.rows[0], {
      reason: "approval", completionEventMs: null, attentionEventId: "request-1",
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(vi.mocked(api).mock.calls.filter(([command]) => command === "notify_session_attention"))
      .toEqual([["notify_session_attention"]]);
    unmount();
  });
});
