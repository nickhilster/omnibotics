/**
 * Agent pane state (OM-29/OM-30): the reducer's contract — streaming
 * deltas accumulate into one entry, message-complete finalizes it, a
 * pending approval blocks sending, auto-declines land as notices (never
 * cards), and resolving an approval unblocks.
 */
import { describe, expect, it } from "vitest";
import {
  agentPaneReducer,
  canSend,
  initialAgentPaneState,
  type AgentPaneViewState,
} from "./useAgentPane";

const started: AgentPaneViewState = agentPaneReducer(initialAgentPaneState, {
  kind: "started",
  result: { threadId: "thread-1", workspace: "/ws", messages: [] },
});

describe("agentPaneReducer", () => {
  it("accumulates deltas into one streaming entry and finalizes on message-complete", () => {
    let s = agentPaneReducer(started, {
      kind: "event",
      event: { type: "delta", delta: "Hel" },
    });
    s = agentPaneReducer(s, { kind: "event", event: { type: "delta", delta: "lo" } });
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0]).toMatchObject({ role: "assistant", text: "Hello", streaming: true });

    s = agentPaneReducer(s, {
      kind: "event",
      event: { type: "message-complete", text: "Hello, done." },
    });
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0]).toMatchObject({ text: "Hello, done.", streaming: false });
  });

  it("blocks sending while a turn is busy", () => {
    let s = agentPaneReducer(started, { kind: "userSent", text: "hi" });
    expect(s.busy).toBe(true);
    expect(canSend(s)).toBe(false);
    s = agentPaneReducer(s, {
      kind: "event",
      event: { type: "turn-completed", status: "completed" },
    });
    expect(s.busy).toBe(false);
    expect(canSend(s)).toBe(true);
  });

  it("a pending approval blocks sending until it is answered", () => {
    const approval = { id: "a-1", paths: ["/ws/a.txt"], reason: "edit" };
    let s = agentPaneReducer(started, {
      kind: "event",
      event: { type: "approval", approval },
    });
    expect(s.pendingApproval).toEqual(approval);
    expect(canSend(s)).toBe(false);

    s = agentPaneReducer(s, {
      kind: "event",
      event: { type: "approval-answered", id: "other", decision: "declined" },
    });
    expect(s.pendingApproval).toEqual(approval);

    s = agentPaneReducer(s, {
      kind: "event",
      event: { type: "approval-answered", id: "a-1", decision: "allow-once" },
    });
    expect(s.pendingApproval).toBeNull();
    expect(canSend(s)).toBe(true);
  });

  it("auto-declines and rejections land as notices, never as approval cards", () => {
    let s = agentPaneReducer(started, {
      kind: "event",
      event: {
        type: "auto-declined",
        kind: "item/commandExecution/requestApproval",
        reason: "always declined",
        message: "A command was declined.",
      },
    });
    expect(s.pendingApproval).toBeNull();
    expect(s.entries.at(-1)).toMatchObject({ role: "notice", text: "A command was declined." });

    s = agentPaneReducer(s, {
      kind: "event",
      event: { type: "rejected", method: "item/unknown", message: "unsupported" },
    });
    expect(s.pendingApproval).toBeNull();
    expect(s.entries.at(-1)?.text).toContain("item/unknown");
  });

  it("disconnect clears busy and any pending approval", () => {
    let s = agentPaneReducer(started, {
      kind: "event",
      event: { type: "approval", approval: { id: "a", paths: [], reason: "" } },
    });
    s = agentPaneReducer(s, {
      kind: "event",
      event: { type: "connection", connected: false, error: "gone" },
    });
    expect(s.connected).toBe(false);
    expect(s.busy).toBe(false);
    expect(s.pendingApproval).toBeNull();
  });

  it("started seeds history from a resume", () => {
    const s = agentPaneReducer(initialAgentPaneState, {
      kind: "started",
      result: {
        threadId: "t",
        workspace: "/ws",
        messages: [
          { role: "user", text: "before" },
          { role: "assistant", text: "earlier" },
        ],
      },
    });
    expect(s.entries.map((e) => [e.role, e.text])).toEqual([
      ["user", "before"],
      ["assistant", "earlier"],
    ]);
  });
});
