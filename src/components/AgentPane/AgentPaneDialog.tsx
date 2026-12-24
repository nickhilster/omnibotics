import React, { useEffect, useRef, useState } from "react";
import {
  Bot,
  CircleStop,
  Info,
  LoaderCircle,
  Play,
  SendHorizontal,
  Wrench,
} from "lucide-react";
import { useTranslation } from "react-i18next";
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
import { ApprovalCard } from "./ApprovalCard";
import { canSend, useAgentPane, type ChatEntry } from "./useAgentPane";

interface AgentPaneDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The selected project's local workspace path (the fixed scope), or null. */
  workspace: string | null;
  workspaceLabel: string | null;
}

function EntryRow({ entry }: { entry: ChatEntry }) {
  if (entry.role === "status") {
    return (
      <li className="flex items-center gap-1.5 text-caption text-muted-foreground">
        <Wrench className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="break-all">{entry.text}</span>
      </li>
    );
  }
  if (entry.role === "notice") {
    return (
      <li className="flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-list text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="break-words">{entry.text}</span>
      </li>
    );
  }
  const isUser = entry.role === "user";
  return (
    <li className={isUser ? "flex justify-end" : "flex justify-start"}>
      <div
        className={
          isUser
            ? "max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-primary px-3 py-2 text-list text-primary-foreground"
            : "max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-list"
        }
      >
        {entry.text}
        {entry.streaming && <span aria-hidden="true"> ▍</span>}
      </div>
    </li>
  );
}

/**
 * Agent pane (OM-29): a Codex session driven in-app, mediated end to end.
 *
 * The scope is fixed to the selected project's workspace before the
 * app-server starts and can never widen mid-session. Command-execution
 * approvals are auto-declined by the mediator and explained in the
 * transcript; in-scope file changes pause the session behind an approval
 * card (OM-30) with allow-once / decline as the only resolutions; every
 * decision is receipted in the task catalogue. Closing this dialog does
 * not stop the session — Stop does.
 */
export const AgentPaneDialog: React.FC<AgentPaneDialogProps> = ({
  open,
  onOpenChange,
  workspace,
  workspaceLabel,
}) => {
  const { t } = useTranslation();
  const { state, start, send, resolve, interrupt, stop } = useAgentPane(open);
  const [draft, setDraft] = useState("");
  const [resumeId, setResumeId] = useState("");
  const [resolving, setResolving] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.entries, state.pendingApproval]);

  const handleSend = () => {
    const text = draft.trim();
    if (!text || !canSend(state)) return;
    setDraft("");
    void send(text);
  };

  const handleResolve = async (decision: "allow-once" | "decline") => {
    setResolving(true);
    try {
      await resolve(decision);
    } finally {
      setResolving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="h-4 w-4" aria-hidden="true" />
            {t("agentPane.title", "Agent Pane")}
          </DialogTitle>
          <DialogDescription className="text-body leading-relaxed">
            {t(
              "agentPane.description",
              "A Codex session in the selected workspace, run through Omnibotics' permission mediation: commands are never approved, file changes inside the workspace ask you once each, and anything outside the workspace is declined automatically. Every decision is receipted.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 break-all font-mono text-caption text-muted-foreground">
            {workspace
              ? `${workspaceLabel ? `${workspaceLabel} — ` : ""}${workspace}`
              : t("agentPane.noWorkspace", "Select a project with a local workspace first.")}
          </span>
          {state.connected ? (
            <>
              <span className="shrink-0 text-caption text-muted-foreground">
                {t("agentPane.thread", "Thread")} {state.threadId?.slice(0, 8)}…
              </span>
              <Button type="button" size="sm" variant="outline" onClick={() => void stop()}>
                <CircleStop className="h-3.5 w-3.5" aria-hidden="true" />
                {t("agentPane.stop", "Stop")}
              </Button>
            </>
          ) : (
            <>
              <Input
                value={resumeId}
                onChange={(e) => setResumeId(e.target.value)}
                placeholder={t("agentPane.resumePlaceholder", "Thread ID to resume (optional)")}
                className="h-8 w-56 text-caption"
                aria-label={t("agentPane.resumePlaceholder", "Thread ID to resume (optional)")}
              />
              <Button
                type="button"
                size="sm"
                disabled={!workspace || state.connecting}
                onClick={() => void start(workspace ?? "", resumeId.trim() || undefined)}
              >
                {state.connecting ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {resumeId.trim()
                  ? t("agentPane.resume", "Resume")
                  : t("agentPane.start", "Start")}
              </Button>
            </>
          )}
        </div>

        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-3"
        >
          {state.entries.length === 0 ? (
            <p className="py-6 text-list text-muted-foreground">
              {state.connected
                ? t("agentPane.emptyConnected", "Session open. Send a message to begin.")
                : t(
                    "agentPane.empty",
                    "No session yet. Start one to talk to Codex in this workspace.",
                  )}
            </p>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="agent-pane-entries">
              {state.entries.map((entry) => (
                <EntryRow key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
        </div>

        {state.pendingApproval && (
          <ApprovalCard
            approval={state.pendingApproval}
            resolving={resolving}
            onResolve={(d) => void handleResolve(d)}
          />
        )}

        <div className="flex items-end gap-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={
              state.pendingApproval
                ? t(
                    "agentPane.blockedByApproval",
                    "Sending is paused until you resolve the approval above.",
                  )
                : t("agentPane.composerPlaceholder", "Message Codex in this workspace…")
            }
            disabled={!canSend(state)}
            rows={2}
            className="flex-1"
            aria-label={t("agentPane.composerPlaceholder", "Message Codex in this workspace…")}
          />
          {state.busy ? (
            <Button type="button" variant="outline" onClick={() => void interrupt()}>
              <CircleStop className="h-4 w-4" aria-hidden="true" />
              {t("agentPane.interrupt", "Interrupt")}
            </Button>
          ) : (
            <Button type="button" onClick={handleSend} disabled={!canSend(state) || !draft.trim()}>
              <SendHorizontal className="h-4 w-4" aria-hidden="true" />
              {t("agentPane.send", "Send")}
            </Button>
          )}
        </div>

        <DialogFooter>
          <span className="mr-auto text-caption text-muted-foreground">
            {t(
              "agentPane.closeHint",
              "Closing this pane keeps the session running; Stop ends it.",
            )}
          </span>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.close", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
