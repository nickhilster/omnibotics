import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/services/api";

interface HookStatus { installed: boolean; detail: string; path: string }

/** Registration changes Codex configuration only after a second explicit action. */
export function CodexHookSettings() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<HookStatus | null>(null);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api<HookStatus>("get_codex_activity_hook_status").then(
      (s) => { if (active) setStatus(s); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, []);

  const change = async (enabled: boolean) => {
    setBusy(true);
    setError(false);
    try {
      setStatus(await api<HookStatus>("set_codex_activity_hook", { enabled }));
      setConfirm(null);
    } catch {
      setError(true);
    } finally { setBusy(false); }
  };

  return <div className="space-y-2 border-t border-border pt-2">
    <p className="font-medium">{t("activity.codexHook", "Codex approval detection")}</p>
    <p className="text-caption text-muted-foreground">
      {t("activity.codexHookHelp", "Optional local hook observes approval requests. It never answers them. After registration, review the hook in Codex /hooks. Some permission requests may bypass hooks.")}
    </p>
    {status && <p className="text-caption">{status.installed
      ? t("activity.codexHookRegistered", "Registered · review trust in Codex /hooks")
      : t("activity.codexHookMissing", "Not fully registered")}</p>}
    {status && <p className="break-all text-caption text-muted-foreground">{status.path}</p>}
    {error && <p role="alert" className="text-caption">
      {t("activity.codexHookError", "Could not update or read Codex hooks. Check the Codex hooks file and retry.")}
    </p>}
    {status && confirm === null && <button type="button" disabled={busy}
      className="rounded-control border px-2 py-1 text-list"
      onClick={() => setConfirm(!status.installed)}>
      {status.installed ? t("activity.codexHookRemove", "Remove Omnibotics hook")
        : t("activity.codexHookEnable", "Register Omnibotics hook")}
    </button>}
    {confirm !== null && <div className="space-y-2">
      <p className="text-caption">{confirm
        ? t("activity.codexHookConfirmAdd", "This adds local commands to your Codex hooks.json. Existing hooks are preserved.")
        : t("activity.codexHookConfirmRemove", "This removes the current Omnibotics commands from your Codex hooks.json.")}</p>
      <button type="button" disabled={busy} className="mr-2 rounded-control border px-2 py-1"
        onClick={() => void change(confirm)}>{t("activity.codexHookConfirm", "Confirm change")}</button>
      <button type="button" disabled={busy} className="rounded-control border px-2 py-1"
        onClick={() => setConfirm(null)}>{t("common.cancel", "Cancel")}</button>
    </div>}
  </div>;
}
