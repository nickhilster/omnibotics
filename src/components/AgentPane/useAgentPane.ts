import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  getAgentPaneStatus,
  interruptAgentPane,
  resolveAgentApproval,
  sendAgentMessage,
  startAgentPane,
  stopAgentPane,
  subscribeAgentPaneEvents,
  type AgentPaneEvent,
  type AgentPaneStartResult,
  type ApprovalDecision,
  type PendingApproval,
} from "@/services/agentPane/agentPaneApi";

/**
 * Agent pane state (OM-29/OM-30). The reducer is pure and holds the whole
 * conversation model: streamed assistant text accumulates into one
 * streaming entry until `message-complete` finalizes it; a pending
 * approval blocks sending (the backend refuses too — the UI mirrors the
 * mediator's rule so the human is never raced); auto-declines and
 * rejections arrive as notices, never as cards.
 */

export interface ChatEntry {
  id: number;
  role: "user" | "assistant" | "status" | "notice";
  text: string;
  streaming?: boolean;
}

export interface AgentPaneViewState {
  connected: boolean;
  connecting: boolean;
  threadId: string | null;
  workspace: string | null;
  busy: boolean;
  entries: ChatEntry[];
  pendingApproval: PendingApproval | null;
  nextId: number;
}

export const initialAgentPaneState: AgentPaneViewState = {
  connected: false,
  connecting: false,
  threadId: null,
  workspace: null,
  busy: false,
  entries: [],
  pendingApproval: null,
  nextId: 1,
};

export type AgentPaneAction =
  | { kind: "event"; event: AgentPaneEvent }
  | { kind: "connecting" }
  | { kind: "started"; result: AgentPaneStartResult }
  | { kind: "startFailed"; message: string }
  | { kind: "userSent"; text: string }
  | { kind: "sendFailed"; message: string }
  | { kind: "stopped" };

function push(state: AgentPaneViewState, role: ChatEntry["role"], text: string): AgentPaneViewState {
  return {
    ...state,
    entries: [...state.entries, { id: state.nextId, role, text }],
    nextId: state.nextId + 1,
  };
}

function applyEvent(state: AgentPaneViewState, event: AgentPaneEvent): AgentPaneViewState {
  switch (event.type) {
    case "connection":
      return event.connected
        ? { ...state, connected: true, connecting: false }
        : {
            ...state,
            connected: false,
            connecting: false,
            busy: false,
            pendingApproval: null,
          };
    case "delta": {
      const last = state.entries[state.entries.length - 1];
      if (last?.role === "assistant" && last.streaming) {
        const entries = state.entries.slice(0, -1);
        entries.push({ ...last, text: last.text + event.delta });
        return { ...state, entries };
      }
      return {
        ...state,
        entries: [
          ...state.entries,
          { id: state.nextId, role: "assistant", text: event.delta, streaming: true },
        ],
        nextId: state.nextId + 1,
      };
    }
    case "message-complete": {
      const last = state.entries[state.entries.length - 1];
      if (last?.role === "assistant" && last.streaming) {
        const entries = state.entries.slice(0, -1);
        entries.push({ ...last, text: event.text, streaming: false });
        return { ...state, entries };
      }
      return push(state, "assistant", event.text);
    }
    case "tool-status":
      return push(state, "status", `${event.title} — ${event.status}`);
    case "turn-started":
      return { ...state, busy: true };
    case "turn-completed": {
      const entries = state.entries.map((e) =>
        e.streaming ? { ...e, streaming: false } : e,
      );
      return { ...state, busy: false, entries };
    }
    case "approval":
      return { ...state, pendingApproval: event.approval };
    case "auto-declined":
      return push(state, "notice", event.message);
    case "rejected":
      return push(
        state,
        "notice",
        `Codex sent an unsupported request (${event.method}); it was rejected.`,
      );
    case "approval-answered":
      return state.pendingApproval?.id === event.id
        ? { ...state, pendingApproval: null }
        : state;
    case "error":
      return push(state, "notice", event.message);
    default:
      return state;
  }
}

export function agentPaneReducer(
  state: AgentPaneViewState,
  action: AgentPaneAction,
): AgentPaneViewState {
  switch (action.kind) {
    case "event":
      return applyEvent(state, action.event);
    case "connecting":
      return { ...state, connecting: true };
    case "started":
      return {
        ...state,
        connected: true,
        connecting: false,
        threadId: action.result.threadId,
        workspace: action.result.workspace,
        busy: false,
        pendingApproval: null,
        entries: action.result.messages.map((m, i) => ({
          id: i + 1,
          role: m.role === "user" ? ("user" as const) : ("assistant" as const),
          text: m.text,
        })),
        nextId: action.result.messages.length + 1,
      };
    case "startFailed":
      return push(
        { ...state, connecting: false, connected: false },
        "notice",
        action.message,
      );
    case "userSent":
      return { ...push(state, "user", action.text), busy: true };
    case "sendFailed":
      return { ...push(state, "notice", action.message), busy: false };
    case "stopped":
      return { ...initialAgentPaneState, entries: state.entries, nextId: state.nextId };
    default:
      return state;
  }
}

/** Sending is blocked while a turn runs or an approval pends (OM-30). */
export function canSend(state: AgentPaneViewState): boolean {
  return state.connected && !state.busy && state.pendingApproval === null;
}

export function useAgentPane(active: boolean) {
  const [state, dispatch] = useReducer(agentPaneReducer, initialAgentPaneState);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    if (!active) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void subscribeAgentPaneEvents((event) => {
      if (!cancelled) dispatch({ kind: "event", event });
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    // Reconcile with the backend in case a session outlived the dialog.
    void getAgentPaneStatus()
      .then((status) => {
        if (cancelled) return;
        if (status.connected && !stateRef.current.connected) {
          dispatch({
            kind: "started",
            result: {
              threadId: status.threadId ?? "",
              workspace: status.workspace ?? "",
              messages: [],
            },
          });
          const pending = status.pendingApprovals[0];
          if (pending) {
            dispatch({
              kind: "event",
              event: { type: "approval", approval: pending },
            });
          }
          if (status.busy) dispatch({ kind: "event", event: { type: "turn-started" } });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [active]);

  const start = useCallback(async (workspace: string, resumeThreadId?: string) => {
    dispatch({ kind: "connecting" });
    try {
      const result = await startAgentPane(workspace, resumeThreadId);
      dispatch({ kind: "started", result });
    } catch (error) {
      dispatch({ kind: "startFailed", message: String(error) });
    }
  }, []);

  const send = useCallback(async (text: string) => {
    dispatch({ kind: "userSent", text });
    try {
      await sendAgentMessage(text);
    } catch (error) {
      dispatch({ kind: "sendFailed", message: String(error) });
    }
  }, []);

  const resolve = useCallback(async (decision: ApprovalDecision) => {
    const approval = stateRef.current.pendingApproval;
    if (!approval) return;
    try {
      await resolveAgentApproval(approval.id, decision);
      dispatch({
        kind: "event",
        event: { type: "approval-answered", id: approval.id, decision },
      });
    } catch (error) {
      dispatch({ kind: "sendFailed", message: String(error) });
    }
  }, []);

  const interrupt = useCallback(async () => {
    try {
      await interruptAgentPane();
    } catch (error) {
      dispatch({ kind: "sendFailed", message: String(error) });
    }
  }, []);

  const stop = useCallback(async () => {
    try {
      await stopAgentPane();
    } catch {
      // Stopping is best-effort from the UI; the backend state is the truth
      // and the next status reconcile will reflect it.
    }
    dispatch({ kind: "stopped" });
  }, []);

  return { state, start, send, resolve, interrupt, stop };
}
