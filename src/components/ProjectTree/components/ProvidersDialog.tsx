// src/components/ProjectTree/components/ProvidersDialog.tsx
/**
 * The Providers surface as a dialog over the main browsing UI (OM-20).
 *
 * Provider scan/choose used to be reachable only from inside Settings (or
 * from empty-state and folder-picker paths that vanish once projects are
 * added). The project tree's Providers button opens this dialog from
 * anywhere, in any project state. The body is the same ProvidersSection
 * used on the Settings page — one surface, two doors.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProvidersSection } from "@/components/SettingsManager/sections/ProvidersSection";

interface ProvidersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  readOnly?: boolean;
}

export function ProvidersDialog({ open, onOpenChange, readOnly = false }: ProvidersDialogProps) {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(true);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("settings.providers.title", "Providers")}</DialogTitle>
        </DialogHeader>
        <div className="rounded-lg border border-border/50 overflow-hidden">
          <ProvidersSection
            isExpanded={isExpanded}
            onToggle={setIsExpanded}
            readOnly={readOnly}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
