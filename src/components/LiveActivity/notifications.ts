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

export function useActivityNotifications() {
  const settings = useActivityNotificationSettings();
  useEffect(() => {
    if (!isTauri() || !isMainWindow() || (settings & 1) === 0 || (settings & 2) !== 0) return;
    let disposed = false;
    let initialized = false;
    let warned = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    const poll = async () => {
      try {
        const snapshot = await api<ActivitySnapshot>("get_live_activity");
        if (disposed) return;
        const keys = completionKeys(snapshot.rows, snapshot.collectedAtMs);
        for (const key of keys) {
          if (disposed) return;
          if (initialized && !seen.has(key)) {
            try { await api("notify_session_completed"); }
            catch {
              if (!warned && !disposed) toast.error("Desktop notification could not be delivered");
              warned = true;
            }
          }
          seen.add(key);
        }
        initialized = true;
        // Keys are only eligible for two minutes. Bound memory across long runs.
        if (seen.size > 1024) {
          for (const key of [...seen].slice(0, seen.size - 512)) seen.delete(key);
        }
      } catch { /* An unavailable collector cannot establish a transition. */ }
      finally { if (!disposed) timer = setTimeout(poll, INTERVAL_MS); }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [settings]);
}
