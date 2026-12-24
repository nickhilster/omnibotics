import React, { useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, FolderOpen, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@/lib/format/number";
import { Num } from "@/lib/format/Num";
import { toast } from "sonner";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Textarea,
} from "@/components/ui";
import type { ClaudeMessage, ClaudeSession, ProviderId } from "@/types";
import { useAppStore } from "@/store/useAppStore";
import { getProviderLabel, getResumeCommand, PROVIDER_IDS } from "@/utils/providers";
import { parseResumeArgs } from "@/utils/resumeArgs";
import {
  buildBatchHandoffPackage,
  type BatchHandoffPackage,
  type HandoffGitState,
} from "@/services/handoff/package";
import {
  createHandoffPackageDir,
  getHandoffDefaultDir,
  getHandoffGitState,
  joinPath,
  loadSessionMessages,
  writeHandoffFile,
} from "@/services/handoff/handoffApi";

interface SessionBatchHandoffDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: ClaudeSession[];
  /** Shared working directory of the project the sessions were selected in. */
  cwd: string | null;
  /** Called after a successful delivery (e.g. to leave selection mode). */
  onDelivered?: () => void;
}

/**
 * Batch hand off (OM-38, spec §3 batch form): multi-selected sessions →
 * ONE package — a batch directory with a BATCH.md index, one
 * `sessions/<NN>-<provider>-<slug>/` subfolder per session (BRIEF.md +
 * transcript.md), and a single top-level handoff.json (kind: "batch").
 * One preview & confirm covers the whole batch; redaction runs across all
 * sessions with the total count in the preview. Batch packages are
 * deterministic — the model digest is a single-handoff option.
 */
export const SessionBatchHandoffDialog: React.FC<SessionBatchHandoffDialogProps> = ({
  open,
  onOpenChange,
  sessions,
  cwd,
  onDelivered,
}) => {
  const { t, i18n } = useTranslation();
  const detectedProviders = useAppStore((s) => s.providers);
  const disabledProviderIds = useAppStore((s) => s.userMetadata?.settings?.disabledProviderIds);
  const savedBaseDir = useAppStore((s) => s.userMetadata?.settings?.handoffBaseDir);
  const resumeCliArgs = useAppStore((s) => s.userMetadata?.settings?.resumeCliArgs);
  const updateUserSettings = useAppStore((s) => s.updateUserSettings);
  const updateSessionMetadata = useAppStore((s) => s.updateSessionMetadata);
  const getSessionDisplayName = useAppStore((s) => s.getSessionDisplayName);

  const [isLoading, setIsLoading] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messagesById, setMessagesById] = useState<Record<string, ClaudeMessage[]> | null>(null);
  const [git, setGit] = useState<HandoffGitState | null>(null);
  const [forkVersion, setForkVersion] = useState("unknown");
  const [targetProvider, setTargetProvider] = useState<string>("claude");
  const [baseDir, setBaseDir] = useState("");
  const [editedIndex, setEditedIndex] = useState<string | null>(null);

  const candidates = useMemo(() => {
    const disabled = new Set(disabledProviderIds ?? []);
    const detected = new Set(detectedProviders.filter((p) => p.is_available).map((p) => p.id as string));
    return PROVIDER_IDS.filter((id) => !disabled.has(id as ProviderId)).sort((a, b) => {
      const da = detected.has(a) ? 0 : 1;
      const db = detected.has(b) ? 0 : 1;
      return da - db;
    });
  }, [detectedProviders, disabledProviderIds]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);
    setMessagesById(null);
    setEditedIndex(null);
    const detectedIds = detectedProviders.filter((p) => p.is_available).map((p) => p.id as string);
    const enabledDetected = detectedIds.filter((id) => !(disabledProviderIds ?? []).includes(id as ProviderId));
    const firstProvider = sessions[0]?.provider ?? "claude";
    setTargetProvider(enabledDetected.find((id) => id !== firstProvider) ?? firstProvider);

    (async () => {
      try {
        const [loaded, gitState, defaultDir, version] = await Promise.all([
          Promise.all(
            sessions.map(async (session) => ({
              id: session.session_id,
              messages: await loadSessionMessages(session.provider ?? "claude", session.file_path),
            })),
          ),
          cwd ? getHandoffGitState(cwd).catch(() => null) : Promise.resolve(null),
          savedBaseDir ? Promise.resolve(savedBaseDir) : getHandoffDefaultDir().catch(() => ""),
          import("@tauri-apps/api/app")
            .then(({ getVersion }) => getVersion())
            .catch(() => "unknown"),
        ]);
        if (cancelled) return;
        setMessagesById(Object.fromEntries(loaded.map((entry) => [entry.id, entry.messages])));
        setGit(gitState);
        setBaseDir(defaultDir);
        setForkVersion(version);
      } catch (error) {
        if (!cancelled) setLoadError(String(error));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessions]);

  const batch: BatchHandoffPackage | null = useMemo(() => {
    if (!messagesById) return null;
    try {
      return buildBatchHandoffPackage({
        targetProvider,
        generatedAt: new Date(),
        forkVersion,
        sessions: sessions.map((session) => {
          const provider = session.provider ?? "claude";
          const { tokens } = parseResumeArgs(resumeCliArgs?.[provider] ?? "");
          return {
            source: {
              provider,
              sessionId: session.actual_session_id,
              title: getSessionDisplayName(session.session_id, session.summary) || session.actual_session_id,
              filePath: session.file_path,
            },
            cwd,
            git,
            messages: messagesById[session.session_id] ?? [],
            resumeCommand: getResumeCommand(
              provider,
              session.actual_session_id,
              cwd ?? undefined,
              session.entrypoint,
              tokens.length > 0 ? tokens.join(" ") : undefined,
            ),
          };
        }),
      });
    } catch {
      return null;
    }
  }, [messagesById, sessions, targetProvider, forkVersion, cwd, git, resumeCliArgs, getSessionDisplayName]);

  useEffect(() => {
    if (batch) setEditedIndex(batch.index);
  }, [batch]);

  const batchDir = batch && baseDir ? joinPath(baseDir, batch.dirName) : "";

  const handleConfirm = async () => {
    if (!batch || !editedIndex || !batchDir) return;
    setIsConfirming(true);
    try {
      await createHandoffPackageDir(batchDir);
      await writeHandoffFile(joinPath(batchDir, "BATCH.md"), editedIndex);
      await writeHandoffFile(joinPath(batchDir, "handoff.json"), batch.manifestJson);
      for (const session of batch.sessions) {
        const sessionDir = joinPath(batchDir, session.path);
        await createHandoffPackageDir(sessionDir);
        await writeHandoffFile(joinPath(sessionDir, "BRIEF.md"), session.pkg.brief);
        await writeHandoffFile(joinPath(sessionDir, "transcript.md"), session.pkg.transcript);
      }

      if (baseDir && baseDir !== savedBaseDir) {
        await updateUserSettings({ handoffBaseDir: baseDir });
      }

      // Provenance badges: app-owned metadata only, one per source session,
      // each pointing at its own subfolder inside the batch package.
      const existing = useAppStore.getState().userMetadata.sessions;
      const at = new Date().toISOString();
      for (const [index, session] of sessions.entries()) {
        const built = batch.sessions[index];
        if (!built) continue;
        await updateSessionMetadata(session.session_id, {
          handoffs: [
            ...(existing[session.session_id]?.handoffs ?? []),
            {
              targetProvider,
              at,
              packagePath: joinPath(batchDir, built.path),
              deliveryMode: "package-only" as const,
            },
          ],
        });
      }

      toast.success(
        t("session.handoff.batchDone", {
          count: batch.stats.sessionCount,
          defaultValue: "Batch handoff package written ({{count}} sessions)",
        }),
      );
      onDelivered?.();
      onOpenChange(false);
    } catch (error) {
      console.error("[handoff] batch confirm failed:", error);
      toast.error(t("session.handoff.error", "Handoff failed"));
    } finally {
      setIsConfirming(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-2xl"
        showCloseButton={!isConfirming}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
            {t("session.handoff.batchTitle", "Hand off selected sessions")}
          </DialogTitle>
          <DialogDescription className="text-body leading-relaxed">
            {t(
              "session.handoff.batchDescription",
              "Assemble ONE batch package for the selected sessions: a BATCH.md index, one subfolder per session with its brief and transcript, and a single manifest. Nothing is written until you confirm.",
            )}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <p className="flex items-center gap-2 py-6 text-list text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("session.handoff.loading", "Assembling the handoff package…")}
          </p>
        ) : loadError || !batch ? (
          <p className="py-4 text-list text-destructive">
            {t("session.handoff.loadError", "Could not assemble the handoff package.")} {loadError ?? ""}
          </p>
        ) : (
          <div className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto pr-1">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-list">
                <span className="font-medium">{t("session.handoff.target", "Target provider")}</span>
                <select
                  value={targetProvider}
                  onChange={(e) => setTargetProvider(e.target.value)}
                  disabled={isConfirming}
                  className="h-9 rounded-md border border-border bg-background px-2 text-list"
                >
                  {candidates.map((id) => (
                    <option key={id} value={id}>
                      {getProviderLabel((key, fallback) => t(key, fallback), id)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-col gap-1 text-list">
                <span className="font-medium">{t("session.handoff.delivery", "Delivery")}</span>
                <span className="flex h-9 items-center text-muted-foreground">
                  {t("session.handoff.batchDelivery", "One batch package (deterministic, no model digest)")}
                </span>
              </div>
            </div>

            <label className="flex flex-col gap-1 text-list">
              <span className="font-medium">{t("session.handoff.baseDir", "Package folder (base directory)")}</span>
              <Input value={baseDir} onChange={(e) => setBaseDir(e.target.value)} disabled={isConfirming} />
              <span className="break-all text-caption text-muted-foreground">{batchDir}</span>
            </label>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-border p-3 text-list sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.batchSessions", "Sessions")}</dt>
                <dd className="font-medium">{batch.stats.sessionCount}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryFiles", "Files touched")}</dt>
                <dd className="font-medium">{batch.stats.filesTouchedCount}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryTranscript", "Transcript size")}</dt>
                <dd className="font-medium"><Num>{formatNumber(batch.stats.transcriptChars, i18n.language)}</Num> chars</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryRedactions", "Redactions")}</dt>
                <dd className="font-medium">{batch.stats.redactionCount}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.batchSharedContext", "Shared context")}</dt>
                <dd className="font-medium">
                  {batch.manifest.sharedContext
                    ? (batch.manifest.sharedContext.git?.branch ?? t("session.handoff.batchSharedCwdOnly", "shared cwd"))
                    : t("session.handoff.batchPerSessionContext", "per-session")}
                </dd>
              </div>
            </dl>

            <ul className="flex flex-col gap-1 text-list">
              {batch.sessions.map((session) => (
                <li key={session.path} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate">
                    <span data-mono="path" className="font-mono text-caption text-muted-foreground">{session.path}/</span>{" "}
                    {session.entry.source.title}
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {session.pkg.stats.redactionCount}{" "}
                    {t("session.handoff.batchRedactionsEach", "redactions")}
                  </span>
                </li>
              ))}
            </ul>

            <label className="flex flex-col gap-1 text-list">
              <span className="font-medium">
                {t("session.handoff.batchIndexLabel", "Batch index (BATCH.md, editable)")}
              </span>
              <Textarea
                value={editedIndex ?? ""}
                onChange={(e) => setEditedIndex(e.target.value)}
                disabled={isConfirming}
                rows={12}
                data-mono="code" className="font-mono text-caption leading-relaxed"
              />
            </label>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isConfirming}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={isConfirming || isLoading || !batch || !editedIndex || !baseDir}
          >
            {isConfirming ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {t("session.handoff.batchConfirm", "Write batch package")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
