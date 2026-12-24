/**
 * IPC wrappers + event subscription for the agent pane (OM-29/OM-30).
 *
 * The pane drives ONE Codex app-server session, spawned and mediated by
 * the Rust side: every server request passes the OM-26 mediator, and
 * approvals arrive as events. The only resolutions the backend accepts
 * are "allow-once" and "decline" — there is no always-allow to send.
 *
 * LIVE-VERIFICATION STATUS: the round-trips are implemented from
 * CodexSidecar's documented protocol (FR-09 caveat) and have not yet been
 * live-verified against a real Codex thread.
 */

import { api } from "@/services/api";

export interface PendingApproval {
  id: string;
  paths: string[];
  reason: string;
}

export interface AgentMessage {
  role: string;
  text: string;
}

export interface AgentPaneStartResult {
  threadId: string;
  workspace: string;
  messages: AgentMessage[];
}

export interface AgentPaneStatus {
  connected: boolean;
  threadId: string | null;
  workspace: string | null;
  busy: boolean;
  canSubmitTurn: boolean;
  pendingApprovals: PendingApproval[];
}

/** Events emitted by the Rust adapter on `agent-pane-event`. */
export type AgentPaneEvent =
  | { type: "connection"; connected: boolean; error: string | null }
  | { type: "delta"; delta: string }
  | { type: "message-complete"; text: string }
  | { type: "tool-status"; title: string; status: string }
  | { type: "turn-started" }
  | { type: "turn-completed"; status: string }
  | { type: "approval"; approval: PendingApproval }
  | { type: "auto-declined"; kind: string; reason: string; message: string }
  | { type: "rejected"; method: string; message: string }
  | { type: "approval-answered"; id: string; decision: string }
  | { type: "error"; message: string };

export const AGENT_PANE_EVENT = "agent-pane-event";

export function startAgentPane(
  workspace: string,
  resumeThreadId?: string,
): Promise<AgentPaneStartResult> {
  return api<AgentPaneStartResult>("agent_pane_start", {
    workspace,
    resumeThreadId: resumeThreadId ?? null,
  });
}

export function sendAgentMessage(text: string): Promise<void> {
  return api<void>("agent_pane_send", { text });
}

export function interruptAgentPane(): Promise<void> {
  return api<void>("agent_pane_interrupt");
}

/** The only two decisions that exist. Anything else is refused in Rust. */
export type ApprovalDecision = "allow-once" | "decline";

export function resolveAgentApproval(
  approvalId: string,
  decision: ApprovalDecision,
): Promise<string> {
  return api<string>("agent_pane_resolve", { approvalId, decision });
}

export function stopAgentPane(): Promise<boolean> {
  return api<boolean>("agent_pane_stop");
}

export function getAgentPaneStatus(): Promise<AgentPaneStatus> {
  return api<AgentPaneStatus>("agent_pane_status");
}

/**
 * Subscribe to pane events (desktop only; the pane is not offered in the
 * read-only WebUI). Returns an unsubscribe function.
 */
export async function subscribeAgentPaneEvents(
  handler: (event: AgentPaneEvent) => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<AgentPaneEvent>(AGENT_PANE_EVENT, (e) => handler(e.payload));
}
