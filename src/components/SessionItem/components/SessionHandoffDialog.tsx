import React, { useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, ClipboardCopy, FolderOpen, LoaderCircle, Rocket, TriangleAlert } from "lucide-react";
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
import type { ClaudeSession, ProviderId } from "@/types";
import { useAppStore } from "@/store/useAppStore";
import { getProviderLabel, getResumeCommand, PROVIDER_IDS } from "@/utils/providers";
import { parseResumeArgs } from "@/utils/resumeArgs";
import { copyTextToClipboard } from "@/utils/clipboard";
import { isTauri } from "@/utils/platform";
import {
  buildHandoffPackage,
  buildSeedPrompt,
  insertDigestIntoBrief,
  type HandoffGitState,
  type HandoffPackage,
} from "@/services/handoff/package";
import {
  buildDigestPrompt,
  findClaudeConfiguredModel,
  resolveDigestModel,
  type DigestModelConfig,
} from "@/services/handoff/digest";
import {
  createHandoffPackageDir,
  generateHandoffDigest,
  getClaudeSettingsScopes,
  getHandoffDefaultDir,
  getHandoffGitState,
  joinPath,
  loadSessionMessages,
  openHandoffLaunchInTerminal,
  revealPackageFile,
  writeHandoffFile,
} from "@/services/handoff/handoffApi";
import { buildSeededLaunchPrompt, supportsSeededLaunch } from "@/services/handoff/launch";
import { redactText } from "@/services/handoff/redaction";
import type { ClaudeMessage } from "@/types";

interface SessionHandoffDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: ClaudeSession;
  providerId: string;
  title: string;
  /** The session's working directory; the menu entry is disabled without one. */
  cwd: string | null;
}

type DeliveryMode = "clipboard" | "package-only" | "launch";
type ClipboardContent = "seed" | "full-brief";

/** move_session.rs's recent-write window: inside it the transcript may still grow. */
const ACTIVE_WINDOW_MS = 120_000;

/**
 * Hand off to… (OM-36, docs/handoff-spec.md §5): target picker, mandatory
 * preview & confirm with an editable brief, then package write + delivery:
 * clipboard, package-only, or — for providers with a verified seeded-launch
 * form (OM-37) — launching the target's own CLI with the seed prompt.
 * Nothing is written, copied or launched before confirm.
 */
export const SessionHandoffDialog: React.FC<SessionHandoffDialogProps> = ({
  open,
  onOpenChange,
  session,
  providerId,
  title,
  cwd,
}) => {
  const { t, i18n } = useTranslation();
  const detectedProviders = useAppStore((s) => s.providers);
  const disabledProviderIds = useAppStore((s) => s.userMetadata?.settings?.disabledProviderIds);
  const savedBaseDir = useAppStore((s) => s.userMetadata?.settings?.handoffBaseDir);
  const resumeCliArgs = useAppStore((s) => s.userMetadata?.settings?.resumeCliArgs);
  const existingHandoffs = useAppStore((s) => s.userMetadata.sessions[session.session_id]?.handoffs);
  const updateUserSettings = useAppStore((s) => s.updateUserSettings);
  const updateSessionMetadata = useAppStore((s) => s.updateSessionMetadata);

  const [isLoading, setIsLoading] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ClaudeMessage[] | null>(null);
  const [git, setGit] = useState<HandoffGitState | null>(null);
  const [forkVersion, setForkVersion] = useState("unknown");
  const [targetProvider, setTargetProvider] = useState<string>(providerId);
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>("clipboard");
  const [clipboardContent, setClipboardContent] = useState<ClipboardContent>("seed");
  const [baseDir, setBaseDir] = useState("");
  const [editedBrief, setEditedBrief] = useState<string | null>(null);
  // Model digest (OM-38): opt-in, default OFF. The deterministic brief is
  // always assembled and shipped; a digest only supplements it.
  const [digestEnabled, setDigestEnabled] = useState(false);
  const [digestText, setDigestText] = useState("");
  const [isGeneratingDigest, setIsGeneratingDigest] = useState(false);
  const [digestError, setDigestError] = useState<string | null>(null);
  const [claudeSettingsModel, setClaudeSettingsModel] = useState<string | null>(null);

  // Seeded launch (OM-37) exists only for providers with a verified
  // new-session CLI form; for every other target the option is absent.
  const launchAvailable = supportsSeededLaunch(targetProvider);
  useEffect(() => {
    if (deliveryMode === "launch" && !launchAvailable) setDeliveryMode("clipboard");
  }, [deliveryMode, launchAvailable]);

  // Target candidates: providers disabled in Settings → Providers are
  // excluded; detected providers come first (spec §5.2). Same-provider
  // targets stay in the list and are labelled (Q3).
  const candidates = useMemo(() => {
    const disabled = new Set(disabledProviderIds ?? []);
    const detected = new Set(
      detectedProviders.filter((p) => p.is_available).map((p) => p.id as string),
    );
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
    setMessages(null);
    setEditedBrief(null);
    setDigestEnabled(false);
    setDigestText("");
    setDigestError(null);
    setClaudeSettingsModel(null);
    setDeliveryMode("clipboard");
    setClipboardContent("seed");
    // Default target: first detected provider other than the source, else
    // the source itself (same-provider handoff is in scope).
    const detectedIds = detectedProviders.filter((p) => p.is_available).map((p) => p.id as string);
    const enabledDetected = detectedIds.filter((id) => !(disabledProviderIds ?? []).includes(id as ProviderId));
    setTargetProvider(enabledDetected.find((id) => id !== providerId) ?? providerId);

    (async () => {
      try {
        const [msgs, gitState, defaultDir, version, settingsScopes] = await Promise.all([
          loadSessionMessages(providerId, session.file_path),
          cwd ? getHandoffGitState(cwd).catch(() => null) : Promise.resolve(null),
          savedBaseDir ? Promise.resolve(savedBaseDir) : getHandoffDefaultDir().catch(() => ""),
          import("@tauri-apps/api/app")
            .then(({ getVersion }) => getVersion())
            .catch(() => "unknown"),
          getClaudeSettingsScopes(cwd ?? undefined).catch(() => null),
        ]);
        if (cancelled) return;
        setMessages(msgs);
        setGit(gitState);
        setBaseDir(defaultDir);
        setForkVersion(version);
        setClaudeSettingsModel(findClaudeConfiguredModel(settingsScopes));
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
  }, [open, session.file_path]);

  const resumeCommand = useMemo(() => {
    const rawArgs = resumeCliArgs?.[providerId] ?? "";
    const { tokens } = parseResumeArgs(rawArgs);
    return getResumeCommand(
      providerId,
      session.actual_session_id,
      cwd ?? undefined,
      session.entrypoint,
      tokens.length > 0 ? tokens.join(" ") : undefined,
    );
  }, [resumeCliArgs, providerId, session.actual_session_id, session.entrypoint, cwd]);

  const pkg: HandoffPackage | null = useMemo(() => {
    if (!messages) return null;
    try {
      return buildHandoffPackage({
        source: {
          provider: providerId,
          sessionId: session.actual_session_id,
          title,
          filePath: session.file_path,
        },
        targetProvider,
        cwd,
        git,
        messages,
        generatedAt: new Date(),
        forkVersion,
        resumeCommand,
      });
    } catch {
      return null;
    }
  }, [messages, providerId, session.actual_session_id, session.file_path, title, targetProvider, cwd, git, forkVersion, resumeCommand]);

  // The brief follows the target; a target change resets the user's edits.
  useEffect(() => {
    if (pkg) setEditedBrief(pkg.brief);
  }, [pkg]);

  // Digest availability comes from settings already present in the app:
  // the Claude Code settings model, or an explicit --model in the target's
  // saved resume args. Nothing configured → the option stays off.
  const digestConfig: DigestModelConfig | null = useMemo(
    () =>
      resolveDigestModel({
        provider: targetProvider,
        claudeSettingsModel,
        resumeCliArgs: resumeCliArgs?.[targetProvider] ?? null,
      }),
    [targetProvider, claudeSettingsModel, resumeCliArgs],
  );
  useEffect(() => {
    if (!digestConfig) setDigestEnabled(false);
  }, [digestConfig]);
  useEffect(() => {
    setDigestText("");
    setDigestError(null);
  }, [targetProvider]);

  const digestActive = digestEnabled && !!digestConfig && digestText.trim().length > 0;
  const digestPkg: HandoffPackage | null = useMemo(() => {
    if (!pkg || !messages || !digestActive) return null;
    try {
      return buildHandoffPackage({
        source: {
          provider: providerId,
          sessionId: session.actual_session_id,
          title,
          filePath: session.file_path,
        },
        targetProvider,
        cwd,
        git,
        messages,
        generatedAt: pkg.manifest.generatedAt ? new Date(pkg.manifest.generatedAt) : new Date(),
        forkVersion,
        resumeCommand,
        digest: digestText,
      });
    } catch {
      return null;
    }
  }, [pkg, messages, digestActive, digestText, providerId, session, title, targetProvider, cwd, git, forkVersion, resumeCommand]);
  const activePkg = digestPkg ?? pkg;
  const finalBrief = useMemo(() => {
    if (editedBrief === null) return null;
    const brief = digestActive ? insertDigestIntoBrief(editedBrief, digestText) : editedBrief;
    return redactText(brief).text;
  }, [editedBrief, digestActive, digestText]);

  const handleGenerateDigest = async () => {
    if (!pkg || !digestConfig) return;
    setIsGeneratingDigest(true);
    setDigestError(null);
    try {
      const text = await generateHandoffDigest(
        targetProvider,
        digestConfig.model,
        buildDigestPrompt(pkg.brief),
        cwd,
      );
      setDigestText(text);
    } catch (error) {
      setDigestError(String(error));
    } finally {
      setIsGeneratingDigest(false);
    }
  };

  const lastModifiedMs = Date.parse(session.last_modified);
  const isRecentlyActive = Number.isFinite(lastModifiedMs) && Date.now() - lastModifiedMs < ACTIVE_WINDOW_MS;
  const packageDir = pkg && baseDir ? joinPath(baseDir, pkg.dirName) : "";
  const briefPath = packageDir ? joinPath(packageDir, "BRIEF.md") : "";

  const handleConfirm = async () => {
    if (!pkg || !activePkg || !finalBrief || !packageDir) return;
    setIsConfirming(true);
    try {
      await createHandoffPackageDir(packageDir);
      await writeHandoffFile(joinPath(packageDir, "BRIEF.md"), finalBrief);
      await writeHandoffFile(joinPath(packageDir, "transcript.md"), activePkg.transcript);
      await writeHandoffFile(joinPath(packageDir, "handoff.json"), activePkg.manifestJson);

      if (baseDir && baseDir !== savedBaseDir) {
        await updateUserSettings({ handoffBaseDir: baseDir });
      }

      // Delivery happens before the provenance record: a handoff is only
      // recorded once it was actually delivered (a failed launch leaves
      // the written package on disk but no badge claiming delivery).
      if (deliveryMode === "launch") {
        const seed = buildSeededLaunchPrompt({ sourceProvider: providerId, briefPath, cwd });
        await openHandoffLaunchInTerminal(targetProvider, seed, cwd);
      } else if (deliveryMode === "clipboard") {
        const text =
          clipboardContent === "full-brief"
            ? finalBrief
            : buildSeedPrompt({ sourceProvider: providerId, briefPath, cwd });
        await copyTextToClipboard(text);
      } else if (isTauri()) {
        await revealPackageFile(briefPath).catch(() => undefined);
      }

      // Provenance badge: app-owned metadata only (spec §5.4).
      await updateSessionMetadata(session.session_id, {
        handoffs: [
          ...(existingHandoffs ?? []),
          {
            targetProvider,
            at: new Date().toISOString(),
            packagePath: packageDir,
            deliveryMode,
          },
        ],
      });

      if (deliveryMode === "launch") {
        toast.success(
          t("session.handoff.doneLaunch", {
            provider: getProviderLabel((key, fallback) => t(key, fallback), targetProvider),
            defaultValue: "Handoff package written — target tool launched with the seed prompt",
          }),
        );
      } else if (deliveryMode === "clipboard") {
        toast.success(t("session.handoff.doneClipboard", "Handoff package written — seed prompt copied to the clipboard"));
      } else {
        toast.success(t("session.handoff.donePackageOnly", "Handoff package written"));
      }
      onOpenChange(false);
    } catch (error) {
      console.error("[handoff] confirm failed:", error);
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
            {t("session.handoff.title", "Hand off session")}
          </DialogTitle>
          <DialogDescription className="text-body leading-relaxed">
            {t(
              "session.handoff.description",
              "Assemble a handoff package (brief, transcript, manifest) for another tool to continue this work. Nothing is written until you confirm.",
            )}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <p className="flex items-center gap-2 py-6 text-list text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("session.handoff.loading", "Assembling the handoff package…")}
          </p>
        ) : loadError || !pkg ? (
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
                      {id === providerId ? ` — ${t("session.handoff.sameProvider", "same provider")}` : ""}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-list">
                <span className="font-medium">{t("session.handoff.delivery", "Delivery")}</span>
                <select
                  value={deliveryMode}
                  onChange={(e) => setDeliveryMode(e.target.value as DeliveryMode)}
                  disabled={isConfirming}
                  className="h-9 rounded-md border border-border bg-background px-2 text-list"
                >
                  <option value="clipboard">{t("session.handoff.deliveryClipboard", "Clipboard (package + seed prompt)")}</option>
                  <option value="package-only">{t("session.handoff.deliveryPackageOnly", "Package only")}</option>
                  {launchAvailable && (
                    <option value="launch">
                      {t("session.handoff.deliveryLaunch", {
                        provider: getProviderLabel((key, fallback) => t(key, fallback), targetProvider),
                        defaultValue: "Open in target tool (seeded launch)",
                      })}
                    </option>
                  )}
                </select>
              </label>
            </div>

            {deliveryMode === "clipboard" && (
              <div className="flex gap-4 text-list">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="handoff-clipboard-content"
                    checked={clipboardContent === "seed"}
                    onChange={() => setClipboardContent("seed")}
                    disabled={isConfirming}
                  />
                  {t("session.handoff.clipboardSeed", "Copy seed prompt (names the brief file)")}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="handoff-clipboard-content"
                    checked={clipboardContent === "full-brief"}
                    onChange={() => setClipboardContent("full-brief")}
                    disabled={isConfirming}
                  />
                  {t("session.handoff.clipboardFullBrief", "Copy the full brief")}
                </label>
              </div>
            )}

            <label className="flex flex-col gap-1 text-list">
              <span className="font-medium">{t("session.handoff.baseDir", "Package folder (base directory)")}</span>
              <Input value={baseDir} onChange={(e) => setBaseDir(e.target.value)} disabled={isConfirming} />
              <span className="break-all text-caption text-muted-foreground">{packageDir}</span>
            </label>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-border p-3 text-list sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryCwd", "Working directory")}</dt>
                <dd className="break-all font-medium">{cwd ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryGit", "Git")}</dt>
                <dd className="font-medium">
                  {git?.available
                    ? `${git.branch ?? "—"} · ${git.changed_entries === 0 ? t("session.handoff.gitClean", "clean") : `${git.changed_entries} changed`}`
                    : t("session.handoff.gitUnavailable", "not a git repo / unavailable")}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryFiles", "Files touched")}</dt>
                <dd className="font-medium">{pkg.stats.filesTouchedCount}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryTranscript", "Transcript size")}</dt>
                <dd className="font-medium"><Num>{formatNumber(pkg.stats.transcriptChars, i18n.language)}</Num> chars</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("session.handoff.summaryRedactions", "Redactions")}</dt>
                <dd className="font-medium">{activePkg?.stats.redactionCount ?? pkg.stats.redactionCount}</dd>
              </div>
            </dl>

            <section aria-label={t("cleanupReview.title", "Operation review")} className="space-y-1 rounded-md border border-border p-3 text-list">
              <h3 className="font-medium">{t("cleanupReview.title", "Operation review")}</h3>
              <p>{t("handoffReview.effect", "Confirmation writes the following local files. The transcript may contain sensitive information that automatic redaction misses.")}</p>
              {packageDir ? (
                <ul data-mono="path" className="break-all font-mono text-caption">
                  {["BRIEF.md", "transcript.md", "handoff.json"].map((name) => (
                    <li key={name}>{joinPath(packageDir, name)}</li>
                  ))}
                </ul>
              ) : <p>{t("handoffReview.noFolder", "Choose a package folder to see the output paths.")}</p>}
              <p className="text-muted-foreground">
                {t("handoffReview.recovery", "Review the brief and delivery choice below. Written files remain on disk if delivery fails.")}
              </p>
            </section>

            {isRecentlyActive && (
              <p className="flex items-start gap-2 rounded-md border border-warning bg-warning/10 p-2 text-list">
                <TriangleAlert className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
                {t(
                  "session.handoff.activeWarning",
                  "This session was modified in the last two minutes — the transcript in the package may be incomplete.",
                )}
              </p>
            )}

            <div className="flex flex-col gap-2 rounded-md border border-border p-3">
              <label className="flex items-center gap-2 text-list font-medium">
                <input
                  type="checkbox"
                  checked={digestEnabled && !!digestConfig}
                  onChange={(e) => setDigestEnabled(e.target.checked)}
                  disabled={!digestConfig || isConfirming || isGeneratingDigest}
                />
                {t("session.handoff.digestToggle", "Include a model digest (optional, off by default)")}
              </label>
              {digestConfig ? (
                <p className="text-caption text-muted-foreground">
                  {t("session.handoff.digestConfigured", {
                    provider: getProviderLabel((key, fallback) => t(key, fallback), targetProvider),
                    model: digestConfig.model,
                    defaultValue:
                      "Runs one locked-down, read-only call through the {{provider}} CLI with your configured model ({{model}}). The digest is generated from the redacted brief only, and you review and edit it below before anything is delivered. The deterministic brief above remains the default and ships regardless.",
                  })}
                </p>
              ) : (
                <p className="text-caption text-muted-foreground">
                  {t(
                    "session.handoff.digestUnavailable",
                    "No configured model was found for this target in the app's settings (Claude Code settings model, or a --model in the provider's saved resume arguments), so the digest stays off. The deterministic brief remains the default.",
                  )}
                </p>
              )}
              {digestEnabled && digestConfig && (
                <>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleGenerateDigest()}
                      disabled={isConfirming || isGeneratingDigest}
                    >
                      {isGeneratingDigest && (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      {t("session.handoff.digestGenerate", "Generate digest")}
                    </Button>
                    {digestError && (
                      <span className="text-caption text-destructive">
                        {t("session.handoff.digestError", "Digest generation failed")}: {digestError}
                      </span>
                    )}
                  </div>
                  <label className="flex flex-col gap-1 text-list">
                    <span className="font-medium">
                      {t("session.handoff.digestLabel", "Digest (review and edit before confirming)")}
                    </span>
                    <Textarea
                      value={digestText}
                      onChange={(e) => setDigestText(e.target.value)}
                      disabled={isConfirming || isGeneratingDigest}
                      rows={6}
                      placeholder={t(
                        "session.handoff.digestPlaceholder",
                        "Generate a digest, then review and edit it here. It is included only when this box is non-empty.",
                      )}
                      className="text-caption leading-relaxed"
                    />
                  </label>
                </>
              )}
            </div>

            <label className="flex flex-col gap-1 text-list">
              <span className="font-medium">{t("session.handoff.briefLabel", "Brief (editable — the confirmed text is what gets written)")}</span>
              <Textarea
                value={editedBrief ?? ""}
                onChange={(e) => setEditedBrief(e.target.value)}
                onBlur={() => setEditedBrief((text) => text === null ? null : redactText(text).text)}
                disabled={isConfirming}
                rows={14}
                data-mono="code" className="font-mono text-caption leading-relaxed"
              />
            </label>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isConfirming}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void handleConfirm()} disabled={isConfirming || isGeneratingDigest || isLoading || !pkg || !finalBrief || !baseDir}>
            {isConfirming ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : deliveryMode === "clipboard" ? (
              <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
            ) : deliveryMode === "launch" ? (
              <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {deliveryMode === "launch"
              ? t("session.handoff.confirmLaunch", {
                  provider: getProviderLabel((key, fallback) => t(key, fallback), targetProvider),
                  defaultValue: "Write package & open in target",
                })
              : t("session.handoff.confirm", "Write package & deliver")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
