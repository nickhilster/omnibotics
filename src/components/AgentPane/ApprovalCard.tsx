import React from "react";
import { FileWarning, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui";
import type {
  ApprovalDecision,
  PendingApproval,
} from "@/services/agentPane/agentPaneApi";

/**
 * Approval card (OM-30): the human surface of the OM-26 mediator.
 *
 * An in-scope file change that passed the mediator's path checks renders
 * here with its concrete paths and reason, and offers EXACTLY two
 * resolutions — allow once, or decline. There is deliberately no
 * "always allow": the mediator's decision type has no such variant, and
 * this card mirrors that. Requests the mediator auto-declined (command
 * executions, out-of-scope paths) never reach this component; they are
 * surfaced as explanations in the transcript instead.
 */
interface ApprovalCardProps {
  approval: PendingApproval;
  resolving: boolean;
  onResolve: (decision: ApprovalDecision) => void;
}

export const ApprovalCard: React.FC<ApprovalCardProps> = ({
  approval,
  resolving,
  onResolve,
}) => {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t("agentPane.approval.title", "Approval needed")}
      data-testid="approval-card"
      className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3"
    >
      <div className="flex items-start gap-2">
        <FileWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-list font-medium">
            {t("agentPane.approval.title", "Approval needed")}
          </p>
          <p className="mt-0.5 text-list text-muted-foreground">
            {t(
              "agentPane.approval.body",
              "Codex wants to change these files inside the workspace. Allowing applies to this request only — you will be asked again next time.",
            )}
          </p>
          {approval.reason && (
            <p className="mt-1.5 text-list italic text-muted-foreground">{approval.reason}</p>
          )}
          <ul className="mt-2 flex flex-col gap-0.5" data-testid="approval-paths">
            {approval.paths.map((path) => (
              <li key={path} className="break-all font-mono text-caption">
                {path}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex gap-1.5">
            <Button
              type="button"
              size="sm"
              onClick={() => onResolve("allow-once")}
              disabled={resolving}
            >
              {resolving && (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              {t("agentPane.approval.allowOnce", "Allow once")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onResolve("decline")}
              disabled={resolving}
            >
              {t("agentPane.approval.decline", "Decline")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
};
