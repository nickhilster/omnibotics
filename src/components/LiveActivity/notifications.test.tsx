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
});
