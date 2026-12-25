export interface ActivityRow {
  key: string;
  sessionId: string;
  agent: string;
  title: string;
  state: string;
  activity: string;
  timestampMs: number;
  evidence: string;
  reason: "completed" | "ended" | "working" | "stale" | "issue" | "unknown" | "approval" | "input" | "attention";
  completionEventMs: number | null;
  providerActivity?: "attention" | "active" | "idle" | "completed" | null;
  attentionEventId?: string | null;
  project: string | null;
}

export const reasonLabels: Record<ActivityRow["reason"], string> = {
  completed: "Provider reported a completed turn",
  ended: "Last recorded response or turn ended",
  working: "Active turn evidence observed",
  stale: "Evidence is stale; current state is unconfirmed",
  issue: "Provider reported an issue",
  unknown: "No verified waiting reason is available",
  approval: "Provider requested approval",
  input: "Provider requested input",
  attention: "Provider reports that attention is needed",
};

export interface ActivitySnapshot {
  rows: ActivityRow[];
  coverage: { agent: string; status: string; lastSeenMs: number | null }[];
  collectedAtMs: number;
}

export function groupActivity(rows: ActivityRow[]): [string | null, ActivityRow[]][] {
  const groups = new Map<string | null, ActivityRow[]>();
  for (const row of rows) {
    const project = row.project || null;
    const group = groups.get(project) ?? [];
    group.push(row);
    groups.set(project, group);
  }
  return [...groups.entries()];
}

export function evidenceAge(timestampMs: number, nowMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0 || timestampMs > nowMs + 60_000) return "Unknown";
  const seconds = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}
