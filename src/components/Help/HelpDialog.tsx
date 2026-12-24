import React, { useState } from "react";
import { ExternalLink, LifeBuoy } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import { APP_NAME, ORIGIN_REPO_URL } from "@/constants/brand";
import { openExternalUrl } from "@/utils/platform";

export type HelpView = "tutorial" | "help";

interface HelpDialogProps {
  open: boolean;
  /** First run opens on the tour; Help opens on the reference sections. */
  initialView: HelpView;
  onClose: () => void;
  onSendFeedback: () => void;
}

interface TutorialStep {
  titleKey: string;
  title: string;
  bodyKey: string;
  body: string;
  hintKey: string;
  hint: string;
}

/**
 * Onboarding, tutorial and Help (OM-50). One dialog, two views:
 *
 * - The tour: six short steps over the core workflows (browse, split
 *   view, handoff, delete safety, the agent pane). Skippable at any
 *   point; closing it in any way marks it seen, and it stays re-openable
 *   from here.
 * - Help: what Omnibotics is (with the fork-of-Omnilogue origin credit),
 *   the read-only/local safety posture in plain language, and where
 *   settings live.
 *
 * Every claim in this copy is true of the shipped build — that is an
 * acceptance criterion of the ticket, not a style note.
 */
export const HelpDialog: React.FC<HelpDialogProps> = ({
  open,
  initialView,
  onClose,
  onSendFeedback,
}) => {
  const { t } = useTranslation();
  const [view, setView] = useState<HelpView>(initialView);
  const [step, setStep] = useState(0);

  const steps: TutorialStep[] = [
    {
      titleKey: "help.tour.welcome.title",
      title: `Welcome to ${APP_NAME}`,
      bodyKey: "help.tour.welcome.body",
      body: `${APP_NAME} keeps every AI coding tool's sessions in one place, on this machine. This short tour covers the essentials — skip it any time, and come back from Help whenever you like.`,
      hintKey: "help.tour.welcome.hint",
      hint: "Takes about a minute.",
    },
    {
      titleKey: "help.tour.browse.title",
      title: "Browse your tools",
      bodyKey: "help.tour.browse.body",
      body: "The sidebar lists your projects and the sessions inside them, across every supported tool — Claude Code, Codex, Cursor, and many more. Tools are found automatically; the Providers button above the project list shows what was detected and lets you turn tools on or off.",
      hintKey: "help.tour.browse.hint",
      hint: "Find it: the sidebar — Library for recent and favourite sessions, Projects for everything.",
    },
    {
      titleKey: "help.tour.split.title",
      title: "Read side by side",
      bodyKey: "help.tour.split.body",
      body: "Open a session to read it. Open more in tabs, and use split view to see up to three at once — handy for comparing how two tools handled the same problem. The pane you are working in stays live; the others hold a saved view until you select them.",
      hintKey: "help.tour.split.hint",
      hint: "Find it: right-click a session → Open in split.",
    },
    {
      titleKey: "help.tour.handoff.title",
      title: "Hand work to another tool",
      bodyKey: "help.tour.handoff.body",
      body: "Right-click any session and choose Hand off to… to build a handoff package — a short brief plus the transcript — that another tool can continue from. You always see the package first and can edit it; nothing is sent anywhere by the app. An optional model-written summary is off by default and is always shown to you before it is used.",
      hintKey: "help.tour.handoff.hint",
      hint: "Find it: right-click a session → Hand off to…",
    },
    {
      titleKey: "help.tour.delete.title",
      title: "Delete without losing work",
      bodyKey: "help.tour.delete.body",
      body: "Deleting a session moves it to Recently deleted first. From there you can restore it — the app checks the held copy before putting it back — and permanent deletion is a separate step you confirm. Archiving is different: it shelves a session inside its own tool, so the working space is clean in both places.",
      hintKey: "help.tour.delete.hint",
      hint: "Find it: sidebar → Recently deleted.",
    },
    {
      titleKey: "help.tour.agentPane.title",
      title: "Talk to Codex here",
      bodyKey: "help.tour.agentPane.body",
      body: "The Agent Pane runs a Codex session from inside Omnibotics, on your own Codex account. Before it changes a file it asks you, one change at a time — there is no “always allow”. Commands are never approved automatically.",
      hintKey: "help.tour.agentPane.hint",
      hint: "Find it: sidebar → Agent Pane.",
    },
  ];

  const isLastStep = step === steps.length - 1;
  const current = steps[step] ?? steps[0]!;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl" showCloseButton>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LifeBuoy className="h-4 w-4" aria-hidden="true" />
            {view === "tutorial"
              ? t("help.tour.title", "Getting started")
              : t("help.title", "Help")}
          </DialogTitle>
          <DialogDescription className="text-body leading-relaxed">
            {view === "tutorial"
              ? t("help.tour.subtitle", "A short tour of the core workflows.")
              : t("help.subtitle", "What Omnibotics is, how it treats your sessions, and where things live.")}
          </DialogDescription>
        </DialogHeader>

        {view === "tutorial" ? (
          <div className="flex flex-col gap-3 py-2">
            <h3 className="text-body font-medium">{t(current.titleKey, current.title)}</h3>
            <p className="text-list leading-relaxed text-muted-foreground">
              {t(current.bodyKey, current.body)}
            </p>
            <p className="text-list text-muted-foreground">{t(current.hintKey, current.hint)}</p>
            <p className="text-caption text-muted-foreground" aria-live="polite">
              {t("help.tour.progress", {
                current: step + 1,
                total: steps.length,
                defaultValue: "Step {{current}} of {{total}}",
              })}
            </p>
          </div>
        ) : (
          <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1 py-2">
            <section>
              <h3 className="pb-1 text-body font-medium">
                {t("help.about.title", "What Omnibotics is")}
              </h3>
              <p className="text-list leading-relaxed text-muted-foreground">
                {t(
                  "help.about.body",
                  "A viewer and workbench for your AI coding sessions, built and maintained by TeamBotics. Omnibotics is a fork of Omnilogue, the open-source project created by jhlee0409, and is released under the MIT License."
                )}{" "}
                <button
                  type="button"
                  onClick={() => void openExternalUrl(ORIGIN_REPO_URL)}
                  className="inline-flex items-center gap-1 text-foreground underline-offset-2 transition-colors hover:text-primary hover:underline"
                >
                  {t("help.about.viewOrigin", "Omnilogue on GitHub")}
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </button>
              </p>
            </section>
            <section>
              <h3 className="pb-1 text-body font-medium">
                {t("help.safety.title", "Your sessions stay yours")}
              </h3>
              <p className="text-list leading-relaxed text-muted-foreground">
                {t(
                  "help.safety.body",
                  "Omnibotics reads your tools' session stores without changing them. The only writes are the ones you ask for — renaming a session, deleting one (to Recently deleted first), or a file change you approve in the Agent Pane. Session content never leaves this machine: there is no account and no cloud sync, and handoff packages are plain files in a folder you choose."
                )}
              </p>
            </section>
            <section>
              <h3 className="pb-1 text-body font-medium">
                {t("help.settings.title", "Where settings live")}
              </h3>
              <p className="text-list leading-relaxed text-muted-foreground">
                {t(
                  "help.settings.body",
                  "App settings — appearance, providers, updates — are in Settings, from the sidebar's Settings row or the gear menu. Settings for one project live in the same place, scoped to the open project."
                )}
              </p>
            </section>
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2">
          {view === "tutorial" ? (
            <>
              <Button type="button" variant="ghost" onClick={onClose} className="mr-auto">
                {t("help.tour.skip", "Skip tour")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setView("help")}
              >
                {t("help.tour.openHelp", "Read the Help page")}
              </Button>
              {step > 0 && (
                <Button type="button" variant="outline" onClick={() => setStep((s) => s - 1)}>
                  {t("common.back", "Back")}
                </Button>
              )}
              {isLastStep ? (
                <Button type="button" onClick={onClose}>
                  {t("help.tour.done", "Done")}
                </Button>
              ) : (
                <Button type="button" onClick={() => setStep((s) => s + 1)}>
                  {t("common.next", "Next")}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStep(0);
                  setView("tutorial");
                }}
                className="mr-auto"
              >
                {t("help.openTour", "Take the tour")}
              </Button>
              <Button type="button" variant="outline" onClick={onSendFeedback}>
                {t("help.sendFeedback", "Send feedback")}
              </Button>
              <Button type="button" onClick={onClose}>
                {t("common.close", "Close")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
