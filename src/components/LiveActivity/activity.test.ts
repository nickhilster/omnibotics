import { describe, expect, it } from "vitest";
import { attentionTransitions, claudeCompletionTransitions, codexAttentionKeys, completionKeys } from "./notifications";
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
  it("alerts only on observed live transitions and preserves state across gaps", () => {
    const previous = new Map<string, { value: boolean; at: number }>();
    const active = row({ agent: "Claude", providerActivity: "active", reason: "working" });
    const waiting = row({ agent: "Claude", providerActivity: "attention", reason: "approval" });
    expect(attentionTransitions([waiting], 110_000, previous)).toEqual([]);
    expect(attentionTransitions([], 110_000, previous)).toEqual([]);
    expect(attentionTransitions([waiting], 110_000, previous)).toEqual([]);
    expect(attentionTransitions([active], 110_000, previous)).toEqual([]);
    expect(attentionTransitions([waiting], 220_001, previous)).toEqual([]);
    expect(attentionTransitions([waiting], 110_000, previous)).toEqual([waiting.key]);
    expect(attentionTransitions([waiting], 110_000, previous)).toEqual([]);
    expect(attentionTransitions([row({ ...active, providerActivity: null })], 110_000, previous)).toEqual([]);
    expect(attentionTransitions([waiting], 110_000, previous)).toEqual([]);
  });
  it("requires a recent active Claude turn before notifying completion", () => {
    const previous = new Map<string, { value: boolean; at: number }>();
    const active = row({ agent: "Claude", providerActivity: "active", reason: "working" });
    const done = row({ agent: "Claude", providerActivity: "completed", reason: "completed" });
    expect(claudeCompletionTransitions([done], 110_000, previous)).toEqual([]);
    expect(claudeCompletionTransitions([active], 110_000, previous)).toEqual([]);
    expect(claudeCompletionTransitions([done], 110_000, previous)).toEqual([done.key]);
    expect(claudeCompletionTransitions([done], 110_000, previous)).toEqual([]);
    claudeCompletionTransitions([active], 110_000, previous);
    expect(claudeCompletionTransitions([done], 230_001, previous)).toEqual([]);
  });
  it("requires a fresh explicit Codex event for attention notifications", () => {
    const approval = row({ reason: "approval", attentionEventId: "request-1" });
    expect(codexAttentionKeys([approval], 110_000)).toEqual(["attention:codex:a:request-1"]);
    expect(codexAttentionKeys([row({ reason: "input" })], 110_000)).toEqual([]);
    expect(codexAttentionKeys([approval], 220_001)).toEqual([]);
    expect(codexAttentionKeys([row({ ...approval, reason: "stale" })], 110_000)).toEqual([]);
  });
});
