import { Activity, Folder, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { api } from "@/services/api";
import { useAppStore } from "@/store/useAppStore";
import { loadSessionsFor } from "@/lib/preloadSession";
import { openSessionRef } from "@/navigation/openSessionRef";
import { sessionRefOf } from "@/navigation/place";
import { evidenceAge, groupActivity, reasonLabels, type ActivityRow, type ActivitySnapshot } from "./types";
import { setActivityNotificationSetting, useActivityNotificationSettings } from "./notifications";
import { isTauri } from "@/utils/platform";
import { CodexHookSettings } from "./CodexHookSettings";

const REFRESH_MS = 10_000;
const PROVIDERS: Record<string, string> = { Codex: "codex", Claude: "claude", Hermes: "hermes" };

async function openActivitySession(row: ActivityRow): Promise<boolean> {
  const provider = PROVIDERS[row.agent];
  if (!provider || !row.project || !row.sessionId) return false;
  const project = useAppStore.getState().projects.find((p) =>
    (p.provider ?? "claude") === provider && p.actual_path === row.project
  );
  if (!project) return false;
  // Resolve through the app's provider reader, never open a path supplied by a log.
  const sessions = await loadSessionsFor(project, true, [row.sessionId]);
  const session = sessions.find((s) => s.actual_session_id === row.sessionId || s.session_id === row.sessionId);
  const ref = sessionRefOf(session);
  if (!ref) return false;
  return (await openSessionRef({ ...ref, projectPath: project.path })) === "opened";
}

export function LiveActivityDialog() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ActivitySnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const notificationSettings = useActivityNotificationSettings();

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const poll = async () => {
      if (disposed || busy || document.hidden) return;
      busy = true;
      try {
        const next = await api<ActivitySnapshot>("get_live_activity");
        if (!disposed) { setSnapshot(next); setFailed(false); }
      } catch {
        if (!disposed) { setSnapshot(null); setFailed(true); }
      } finally {
        busy = false;
        if (!disposed) timer = setTimeout(poll, REFRESH_MS);
      }
    };
    const onVisibility = () => {
      if (!document.hidden) { clearTimeout(timer); void poll(); }
    };
    void poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [open, refresh]);

  const navigate = async (row: ActivityRow) => {
    try {
      if (await openActivitySession(row)) { setOpen(false); return; }
    } catch { /* A removed or unavailable session is reported below. */ }
    toast.error(t("activity.sessionUnavailable", "Session is no longer available"));
  };

  const renderRow = (row: ActivityRow) => (
    <li key={row.key} className="rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{row.agent} · {row.title}</span>
        <span className="text-caption text-muted-foreground">{row.state}</span>
      </div>
      <p className="mt-1 text-list">{row.activity}</p>
      <p className="text-caption">{t(`activity.reason.${row.reason}`, reasonLabels[row.reason] ?? reasonLabels.unknown)}</p>
      <p className="text-caption text-muted-foreground">
        {row.evidence} · {evidenceAge(row.timestampMs, snapshot?.collectedAtMs ?? Date.now())}
      </p>
      {row.project && (
        <button type="button" className="mt-2 text-caption underline" onClick={() => void navigate(row)}>
          {t("activity.openSession", "Open session")}
        </button>
      )}
    </li>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) { setSnapshot(null); setFailed(false); }
    }}>
      <DialogTrigger asChild>
        <button type="button" className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={t("activity.title", "Live activity")} title={t("activity.title", "Live activity")}>
          <Activity className="h-4 w-4" aria-hidden="true" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("activity.title", "Live activity")}</DialogTitle>
          <DialogDescription>{t("activity.description", "Read-only activity from local session evidence. A recent session may be idle.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="rounded-control border px-2 py-1 text-list" aria-pressed={grouped}
            onClick={() => setGrouped(!grouped)}>
            <Folder className="mr-1 inline h-4 w-4" aria-hidden="true" />
            {t("activity.group", "Group by project")}
          </button>
          <button type="button" className="rounded-control border px-2 py-1 text-list" onClick={() => setRefresh((n) => n + 1)}>
            <RefreshCw className="mr-1 inline h-4 w-4" aria-hidden="true" />
            {t("common.refresh", "Refresh")}
          </button>
        </div>
        {isTauri() && <fieldset className="space-y-2 rounded-md border border-border p-3 text-list">
          <legend className="px-1 font-medium">{t("activity.notifications", "Local notifications")}</legend>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={(notificationSettings & 1) !== 0}
              onChange={(e) => setActivityNotificationSetting(1, e.target.checked)} />
            {t("activity.notifyCodexEvents", "Notify on completion or verified attention requests")}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={(notificationSettings & 2) !== 0}
              onChange={(e) => setActivityNotificationSetting(2, e.target.checked)} />
            {t("activity.quiet", "Quiet mode")}
          </label>
          <p className="text-caption text-muted-foreground">
            {t("activity.notificationHelp", "Notifications run while the desktop app is open. No session text is sent to the notification service.")}
          </p>
          <CodexHookSettings />
        </fieldset>}
        {failed && <p role="alert">{t("activity.failed", "Activity could not be loaded.")}</p>}
        {!snapshot && !failed && <p role="status">{t("common.loadingSessions", "Loading sessions…")}</p>}
        {snapshot && <>
          <p className="text-caption text-muted-foreground">
            {snapshot.coverage.map((c) => `${c.agent} · ${c.status}`).join("  |  ")}
          </p>
          {snapshot.rows.length === 0 && <p>{t("activity.empty", "No recent sessions with readable activity evidence.")}</p>}
          {grouped ? groupActivity(snapshot.rows).map(([project, rows]) => (
            <section key={project ?? "unknown"} className="space-y-2">
              <h3 className="break-all font-medium">{project ?? t("activity.unknownProject", "Unknown project")}</h3>
              <ul className="space-y-2">{rows.map(renderRow)}</ul>
            </section>
          )) : <ul className="space-y-2">{snapshot.rows.map(renderRow)}</ul>}
        </>}
      </DialogContent>
    </Dialog>
  );
}
