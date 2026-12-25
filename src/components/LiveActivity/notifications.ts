import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "@/services/api";
import { isMainWindow, isTauri } from "@/utils/platform";
import type { ActivityRow, ActivitySnapshot } from "./types";

const SETTINGS_KEY = "omnibotics.activityNotifications";
const CHANGE_EVENT = "omnibotics-activity-notifications";
const INTERVAL_MS = 15_000;

// Bit 1 enables notifications, bit 2 temporarily silences them.
function readSettings(): number {
  try {
    const value = Number(window.localStorage.getItem(SETTINGS_KEY) ?? 0);
    return Number.isInteger(value) && value >= 0 && value <= 3 ? value : 0;
  } catch { return 0; }
}
function subscribe(listener: () => void) {
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}
export function setActivityNotificationSetting(bit: 1 | 2, enabled: boolean) {
  const current = readSettings();
  try {
    window.localStorage.setItem(SETTINGS_KEY, String(enabled ? current | bit : current & ~bit));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    toast.error("Could not save notification preferences");
  }
}
export function useActivityNotificationSettings() {
  return useSyncExternalStore(subscribe, readSettings, () => 0);
}

/** Only explicit, fresh provider completion events can produce a notification. */
export function completionKeys(rows: ActivityRow[], now: number): string[] {
  return rows.flatMap((row) => {
    const at = row.completionEventMs;
    return row.agent === "Codex" && row.reason === "completed" && at != null &&
      at > 0 && at <= now && now - at <= 120_000
      ? [`${row.key}:${at}`] : [];
  });
}

export function codexAttentionKeys(rows: ActivityRow[], now: number): string[] {
  return rows.flatMap((row) =>
    row.agent === "Codex" && row.attentionEventId &&
    (row.reason === "approval" || row.reason === "input") &&
    row.timestampMs > 0 && row.timestampMs <= now && now - row.timestampMs <= 120_000
      ? [`attention:${row.key}:${row.attentionEventId}`] : []);
}

/** Only a directly observed transition into live waiting can alert. Missing
 * evidence leaves the previous observation intact, avoiding replay alerts. */
export function attentionTransitions(
  rows: ActivityRow[], now: number, previous: Map<string, { value: boolean; at: number }>,
): string[] {
  const transitions: string[] = [];
  for (const row of rows) {
    if (row.agent !== "Claude" || !row.providerActivity ||
      row.timestampMs <= 0 || row.timestampMs > now || now - row.timestampMs > 120_000) continue;
    const waiting = row.providerActivity === "attention" &&
      ["approval", "input", "attention"].includes(row.reason);
    if (row.providerActivity === "attention" && !waiting) continue;
    const prior = previous.get(row.key);
    if (waiting && prior?.value === false && now - prior.at <= 120_000) transitions.push(row.key);
    previous.set(row.key, { value: waiting, at: now });
  }
  return transitions;
}

/** Claude's live done status has no event timestamp. Require a previously
 * observed active turn before treating it as a new completion. */
export function claudeCompletionTransitions(
  rows: ActivityRow[], now: number, previous: Map<string, { value: boolean; at: number }>,
): string[] {
  const transitions: string[] = [];
  for (const row of rows) {
    if (row.agent !== "Claude" || !row.providerActivity ||
      row.timestampMs <= 0 || row.timestampMs > now || now - row.timestampMs > 120_000) continue;
    if (row.providerActivity === "active" || row.providerActivity === "attention") {
      previous.set(row.key, { value: true, at: now });
    } else if (row.providerActivity === "completed") {
      const prior = previous.get(row.key);
      if (prior?.value === true && now - prior.at <= 120_000 && row.reason === "completed") transitions.push(row.key);
      previous.set(row.key, { value: false, at: now });
    } else if (row.providerActivity === "idle") {
      previous.set(row.key, { value: false, at: now });
    }
  }
  return transitions;
}

export function useActivityNotifications() {
  const settings = useActivityNotificationSettings();
  useEffect(() => {
    if (!isTauri() || !isMainWindow() || (settings & 1) === 0 || (settings & 2) !== 0) return;
    let disposed = false;
    let initialized = false;
    let warned = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    const attention = new Map<string, { value: boolean; at: number }>();
    const claudeTurns = new Map<string, { value: boolean; at: number }>();
    const poll = async () => {
      try {
        const snapshot = await api<ActivitySnapshot>("get_live_activity");
        if (disposed) return;
        const keys = completionKeys(snapshot.rows, snapshot.collectedAtMs);
        const attentionKeys = codexAttentionKeys(snapshot.rows, snapshot.collectedAtMs);
        const waiting = attentionTransitions(snapshot.rows, snapshot.collectedAtMs, attention);
        const completed = claudeCompletionTransitions(snapshot.rows, snapshot.collectedAtMs, claudeTurns);
        for (const key of [...keys, ...attentionKeys]) {
          if (disposed) return;
          if (initialized && !seen.has(key)) {
            try { await api(key.startsWith("attention:") ? "notify_session_attention" : "notify_session_completed"); }
            catch {
              if (!warned && !disposed) toast.error("Desktop notification could not be delivered");
              warned = true;
            }
          }
          seen.add(key);
        }
        const commands = [
          ...waiting.map(() => "notify_session_attention"),
          ...completed.map(() => "notify_session_completed"),
        ];
        for (const command of commands) {
          if (disposed) return;
          if (initialized) {
            try { await api(command); }
            catch {
              if (!warned && !disposed) toast.error("Desktop notification could not be delivered");
              warned = true;
            }
          }
        }
        initialized = true;
        // Keys are only eligible for two minutes. Bound memory across long runs.
        if (seen.size > 1024) {
          for (const key of [...seen].slice(0, seen.size - 512)) seen.delete(key);
        }
        if (attention.size > 2048) {
          for (const key of [...attention.keys()].slice(0, attention.size - 1024)) attention.delete(key);
        }
        if (claudeTurns.size > 2048) {
          for (const key of [...claudeTurns.keys()].slice(0, claudeTurns.size - 1024)) claudeTurns.delete(key);
        }
      } catch { /* An unavailable collector cannot establish a transition. */ }
      finally { if (!disposed) timer = setTimeout(poll, INTERVAL_MS); }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [settings]);
}
