import React, { useEffect, useRef } from "react";
import { HelpDialog, type HelpView } from "@/components/Help/HelpDialog";
import { useModal } from "@/contexts/modal";
import { useAppStore } from "@/store/useAppStore";

/**
 * Help dialog container (OM-50): wires the modal system, the first-run
 * rule and the feedback hand-off.
 *
 * First run: when the persisted `hasSeenOnboarding` loads as false, the
 * dialog opens once, on the tour. Any close (Skip, Done, Close, X,
 * Escape) marks it seen through the settings slice, so it never
 * auto-opens again; Help re-opens it any time, landing on the reference
 * view with the tour one click away.
 */
export const HelpDialogContainer: React.FC = () => {
  const { isOpen, closeModal, openModal } = useModal();
  const hasSeenOnboarding = useAppStore((s) => s.hasSeenOnboarding);
  const setHasSeenOnboarding = useAppStore((s) => s.setHasSeenOnboarding);
  const autoOpenedRef = useRef(false);
  const firstRunRef = useRef(false);

  useEffect(() => {
    // null = the persisted value has not loaded yet; only an explicit
    // false (loaded, never seen) triggers the one-time auto-open.
    if (hasSeenOnboarding === false && !autoOpenedRef.current) {
      autoOpenedRef.current = true;
      firstRunRef.current = true;
      openModal("help");
    }
  }, [hasSeenOnboarding, openModal]);

  if (!isOpen("help")) return null;

  const initialView: HelpView = firstRunRef.current ? "tutorial" : "help";

  return (
    <HelpDialog
      open={true}
      initialView={initialView}
      onClose={() => {
        firstRunRef.current = false;
        void setHasSeenOnboarding(true);
        closeModal("help");
      }}
      onSendFeedback={() => openModal("feedback")}
    />
  );
};
