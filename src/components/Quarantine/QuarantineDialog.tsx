import React, { useCallback, useEffect, useState } from "react";
import { ArchiveRestore, LoaderCircle, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import { useAppStore } from "@/store/useAppStore";
import {
  listQuarantineItems,
  purgeQuarantineItem,
  restoreQuarantineItem,
  type QuarantineItem,
} from "@/services/quarantine/quarantineApi";

interface QuarantineDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function ageLabel(ms: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Quarantine (OM-28): the held items from cleanup actions (per-session
 * delete, clear-unavailable), each with its age and source. Restore returns
 * an item to its original location after the backend verifies it against
 * its catalogue receipt digest — a mismatch fails closed and the item
 * stays held. Permanent deletion is a separate, explicitly confirmed
 * action; nothing here deletes on a single click.
 */
export const QuarantineDialog: React.FC<QuarantineDialogProps> = ({ open, onOpenChange }) => {
  const { t } = useTranslation();
  const refreshAllConversations = useAppStore((s) => s.refreshAllConversations);
  const [items, setItems] = useState<QuarantineItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [purgeConfirmId, setPurgeConfirmId] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setItems(await listQuarantineItems());
    } catch (error) {
      setLoadError(String(error));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setItems(null);
    setPurgeConfirmId(null);
    void load();
  }, [open, load]);

  const held = (items ?? []).filter((item) => item.status === "held");
  const resolved = (items ?? []).filter((item) => item.status !== "held");

  const handleRestore = async (item: QuarantineItem) => {
    setBusyId(item.id);
    try {
      await restoreQuarantineItem(item.id);
      toast.success(
        t("quarantine.restored", {
          path: item.originalPath,
          defaultValue: "Restored to {{path}}",
        }),
      );
      await load();
      void refreshAllConversations().catch(() => undefined);
    } catch (error) {
      toast.error(t("quarantine.restoreFailed", "Restore failed"), { description: String(error) });
    } finally {
      setBusyId(null);
    }
  };

  const handlePurge = async (item: QuarantineItem) => {
    setBusyId(item.id);
    try {
      await purgeQuarantineItem(item.id, true);
      toast.success(t("quarantine.purged", "Permanently deleted"));
      setPurgeConfirmId(null);
      await load();
    } catch (error) {
      toast.error(t("quarantine.purgeFailed", "Permanent deletion failed"), {
        description: String(error),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" showCloseButton={busyId === null}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            {t("quarantine.title", "Quarantine")}
          </DialogTitle>
          <DialogDescription className="text-body leading-relaxed">
            {t(
              "quarantine.description",
              "Sessions removed by cleanup are held here first — nothing is permanently deleted by a cleanup action. Restore returns an item to its original location after verifying it against its catalogue receipt; permanent deletion is separate and always confirmed.",
            )}
          </DialogDescription>
        </DialogHeader>

        {items === null && !loadError ? (
          <p className="flex items-center gap-2 py-6 text-list text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common.loading", "Loading...")}
          </p>
        ) : loadError ? (
          <p className="py-4 text-list text-destructive">
            {t("quarantine.loadError", "Could not load the quarantine.")} {loadError}
          </p>
        ) : held.length === 0 && resolved.length === 0 ? (
          <p className="py-6 text-list text-muted-foreground">
            {t("quarantine.empty", "Nothing is being held in quarantine.")}
          </p>
        ) : (
          <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1">
            {held.length > 0 && (
              <ul className="flex flex-col gap-2" data-testid="quarantine-held-list">
                {held.map((item) => (
                  <li key={item.id} className="rounded-md border border-border p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-all text-list font-medium">{item.originalPath}</p>
                        <p className="mt-0.5 text-caption text-muted-foreground">
                          {item.provider ?? "—"} · {item.source} · {ageLabel(item.quarantinedAtMs, now)} ·{" "}
                          {item.kind} · {formatBytes(item.size)}
                        </p>
                        <p className="mt-0.5 break-all font-mono text-caption text-muted-foreground/70">
                          sha256 {item.digest.slice(0, 16)}…
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void handleRestore(item)}
                          disabled={busyId !== null}
                        >
                          {busyId === item.id ? (
                            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {t("quarantine.restore", "Restore")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => setPurgeConfirmId(item.id)}
                          disabled={busyId !== null}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          {t("quarantine.deletePermanently", "Delete permanently")}
                        </Button>
                      </div>
                    </div>
                    {purgeConfirmId === item.id && (
                      <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
                        <p className="text-list text-destructive">
                          {t(
                            "quarantine.purgeConfirmText",
                            "Permanently delete this item? This cannot be undone and bypasses the system trash.",
                          )}
                        </p>
                        <div className="flex shrink-0 gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPurgeConfirmId(null)}
                            disabled={busyId !== null}
                          >
                            {t("common.cancel", "Cancel")}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={() => void handlePurge(item)}
                            disabled={busyId !== null}
                          >
                            {t("quarantine.purgeConfirmButton", "Permanently delete")}
                          </Button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {resolved.length > 0 && (
              <div>
                <h3 className="pb-1 text-caption font-medium text-muted-foreground">
                  {t("quarantine.resolvedTitle", "Resolved")}
                </h3>
                <ul className="flex flex-col gap-1">
                  {resolved.map((item) => (
                    <li key={item.id} className="flex items-baseline justify-between gap-3 text-list">
                      <span className="min-w-0 break-all text-muted-foreground">{item.originalPath}</span>
                      <span className="shrink-0 text-caption text-muted-foreground">
                        {item.status === "restored"
                          ? t("quarantine.statusRestored", "restored")
                          : t("quarantine.statusPurged", "permanently deleted")}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busyId !== null}>
            {t("common.close", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
