import { describe, expect, it } from "vitest";
import { completionKeys } from "./notifications";
import { evidenceAge, groupActivity, type ActivityRow } from "./types";

const row = (overrides: Partial<ActivityRow> = {}): ActivityRow => ({
  key: "codex:a", sessionId: "a", agent: "Codex", title: "A",
  state: "Ended", activity: "Last turn ended", timestampMs: 100_000,
  evidence: "Codex turn lifecycle", reason: "completed", completionEventMs: 100_000,
  project: "/project-a", ...overrides,
});

describe("activity evidence", () => {
  it("groups projects while preserving provider identities and unknown locations", () => {
    const a = row();
    const b = row({ key: "claude:a", agent: "Claude" });
    const c = row({ key: "codex:c", project: "/project-b" });
    const unknown = row({ key: "hermes:a", agent: "Hermes", project: null });
    expect(groupActivity([a, b, c, unknown])).toEqual([
      ["/project-a", [a, b]], ["/project-b", [c]], [null, [unknown]],
    ]);
  });
  it("labels old and invalid timestamps", () => {
    expect(evidenceAge(100_000, 220_000)).toBe("2m ago");
    expect(evidenceAge(0, 220_000)).toBe("Unknown");
    expect(evidenceAge(500_000, 220_000)).toBe("Unknown");
  });
  it("only accepts fresh explicit completion events from supported providers", () => {
    expect(completionKeys([
      row(), row({ key: "stale", reason: "stale" }),
      row({ key: "unknown", reason: "unknown" }),
      row({ key: "other", agent: "Claude" }),
      row({ key: "abort", reason: "ended" }),
      row({ key: "no-event", completionEventMs: null }),
    ], 150_000)).toEqual(["codex:a:100000"]);
    expect(completionKeys([row()], 220_001)).toEqual([]);
    expect(completionKeys([row()], 99_999)).toEqual([]);
  });
});
