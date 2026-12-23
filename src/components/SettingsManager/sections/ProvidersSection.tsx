/**
 * ProvidersSection Component
 *
 * The Providers settings surface (OM-2): every coding agent / IDE the app
 * supports, whether it was detected on this machine, where its data lives,
 * and a switch to include or exclude it from browsing. Before this section
 * the full provider list existed nowhere in the UI — other providers
 * surfaced only through a buried "Find other providers" action, and Claude
 * Code was the only provider visible by default.
 */

import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ProviderMark } from "@/components/ui/providerMark";
import { ChevronDown, ChevronRight, Blocks, RefreshCw, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";
import { useAnalyticsNavigation } from "@/hooks/analytics/useAnalyticsNavigation";
import { openSettingsSection } from "../settingsNavigation";
import {
  PROVIDER_IDS,
  getProviderLabel,
  normalizeProviderIds,
} from "@/utils/providers";
import {
  visibleProviderRows,
  type ProviderStatus,
} from "./providersFilterUtils";
import type { ProviderId } from "@/types";

interface ProvidersSectionProps {
  isExpanded: boolean;
  onToggle: (open: boolean) => void;
  readOnly?: boolean;
}



/**
 * Providers with their own settings page inside Settings (OM-19). Claude
 * Code is the only one today — its settings.json editor and Claude-only
 * sections live on its provider page, reached from this row.
 */
const PROVIDERS_WITH_SETTINGS_PAGE: ReadonlySet<ProviderId> = new Set(["claude"]);

const STATUS_CLASSES: Record<ProviderStatus, string> = {
  detected: "text-emerald-700 dark:text-emerald-300",
  "no-sessions": "text-amber-700 dark:text-amber-300",
  "not-detected": "text-muted-foreground",
};

export function ProvidersSection({
  isExpanded,
  onToggle,
  readOnly = false,
}: ProvidersSectionProps) {
  const { t } = useTranslation();
  const { switchToSettings } = useAnalyticsNavigation();
  const {
    providers,
    hasDetectedProviders,
    isDetectingProviders,
    isLoadingProjects,
    detectProviders,
    discoverProviders,
    setProviderEnabled,
    providersOnlyDetected,
    setProvidersOnlyDetected,
    userMetadata,
  } = useAppStore();

  // Opening the section with no detection result yet runs a plain detection
  // (no persistence, no rescan) so the list can show real statuses instead
  // of a wall of "not detected".
  const detectRequestedRef = useRef(false);
  useEffect(() => {
    if (
      isExpanded &&
      !detectRequestedRef.current &&
      providers.length === 0 &&
      !isDetectingProviders
    ) {
      detectRequestedRef.current = true;
      void detectProviders();
    }
  }, [isExpanded, providers.length, isDetectingProviders, detectProviders]);

  const disabledProviderIds = useMemo(
    () =>
      normalizeProviderIds(userMetadata?.settings?.disabledProviderIds ?? []),
    [userMetadata]
  );

  const rows = useMemo(
    () =>
      PROVIDER_IDS.map((id) => {
        const info = providers.find((p) => p.id === id);
        const status: ProviderStatus = !info
          ? "not-detected"
          : info.is_available
            ? "detected"
            : "no-sessions";
        return { id, info, status };
      }),
    [providers]
  );

  const visibleRows = useMemo(
    () => visibleProviderRows(rows, providersOnlyDetected),
    [rows, providersOnlyDetected]
  );

  const detectedCount = rows.filter((row) => row.status === "detected").length;
  const enabledDetectedCount = providers.filter(
    (p) =>
      p.is_available && !disabledProviderIds.includes(p.id as ProviderId)
  ).length;
  const isDiscovering = isDetectingProviders || isLoadingProjects;

  const statusLabel = (status: ProviderStatus): string => {
    switch (status) {
      case "detected":
        return t("settings.providers.statusDetected", "Detected");
      case "no-sessions":
        return t("settings.providers.statusNoSessions", "Found, no sessions yet");
      case "not-detected":
        return t("settings.providers.statusNotDetected", "Not detected");
    }
  };

  const handleToggle = async (id: ProviderId, enabled: boolean) => {
    try {
      await setProviderEnabled(id, enabled);
    } catch {
      toast.error(
        t("settings.providers.saveFailed", "Failed to save provider settings")
      );
    }
  };

  return (
    <Collapsible open={isExpanded} onOpenChange={onToggle} className="w-full">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex items-center justify-between w-full p-4 text-left hover:bg-muted/30 transition-colors"
        >
          <div className="flex items-center gap-2">
            <Blocks className="h-4 w-4 text-primary shrink-0" />
            <div>
              <h3 className="text-body font-medium text-foreground">
                {t("settings.providers.title", "Providers")}
              </h3>
              <p className="text-list text-muted-foreground">
                {t(
                  "settings.providers.description",
                  "Every coding agent and IDE this app can browse. Detected providers are searched on this machine; switch one off to exclude it from browsing."
                )}
              </p>
            </div>
          </div>
          {isExpanded ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="p-4 pt-0 space-y-3 border-t border-border/40">
          <div className="flex items-center justify-between gap-2 pt-3">
            <p className="text-list text-muted-foreground">
              {hasDetectedProviders
                ? t("settings.providers.summary", {
                    defaultValue:
                      "{{detected}} of {{total}} providers detected on this machine.",
                    detected: detectedCount,
                    total: PROVIDER_IDS.length,
                  })
                : t(
                    "settings.providers.notScanned",
                    "Detection has not run yet on this machine."
                  )}
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void discoverProviders()}
              disabled={isDiscovering || readOnly}
            >
              <RefreshCw
                className={cn("h-4 w-4 mr-2", isDiscovering && "animate-spin")}
              />
              <span>
                {hasDetectedProviders
                  ? t("settings.providers.rescan", "Re-scan")
                  : t("settings.providers.scan", "Scan")}
              </span>
            </Button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <h4 className="text-list font-medium text-foreground">
              {t(
                "settings.providers.chooseHeading",
                "Choose which providers to scan and browse"
              )}
            </h4>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-list text-muted-foreground">
                {t("settings.providers.onlyDetected", "Only detected")}
              </span>
              <Switch
                checked={providersOnlyDetected}
                onCheckedChange={(checked) =>
                  void setProvidersOnlyDetected(checked)
                }
                disabled={readOnly}
                aria-label={t(
                  "settings.providers.onlyDetected",
                  "Only detected"
                )}
              />
            </div>
          </div>

          <div className="space-y-2">
            {hasDetectedProviders && visibleRows.length === 0 && (
              <p className="text-list text-muted-foreground px-3.5 py-2.5">
                {t(
                  "settings.providers.noneDetected",
                  "No providers detected on this machine yet."
                )}
              </p>
            )}
            {visibleRows.map(({ id, info, status }) => {
              const label = getProviderLabel(
                (key, fallback) => t(key, fallback),
                id
              );
              const isEnabled = !disabledProviderIds.includes(id);
              // The slice refuses to switch off the last enabled detected
              // provider; mirror that here so the switch is simply inert.
              const isLastEnabled =
                isEnabled && status === "detected" && enabledDetectedCount <= 1;
              return (
                <div
                  key={id}
                  className="flex items-center gap-3 rounded-lg border border-border/50 bg-background/60 px-3.5 py-2.5"
                >
                  <ProviderMark provider={id} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-list font-medium text-foreground">
                        {label}
                      </span>
                      <span className="font-mono text-caption text-muted-foreground">
                        ({id})
                      </span>
                      <span
                        className={cn(
                          "text-caption font-medium",
                          STATUS_CLASSES[status]
                        )}
                      >
                        {statusLabel(status)}
                      </span>
                    </div>
                    {info?.base_path && (
                      <p
                        className="font-mono text-caption text-muted-foreground truncate"
                        title={info.base_path}
                      >
                        {info.base_path}
                      </p>
                    )}
                  </div>
                  {PROVIDERS_WITH_SETTINGS_PAGE.has(id) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        openSettingsSection("claude-code");
                        switchToSettings();
                      }}
                      aria-label={t("settings.providers.configureLabel", {
                        defaultValue: "Open {{name}} settings",
                        name: label,
                      })}
                    >
                      <Settings2 className="h-4 w-4 mr-1.5" />
                      <span>{t("settings.providers.configure", "Settings")}</span>
                    </Button>
                  )}
                  <Switch
                    checked={isEnabled}
                    onCheckedChange={(checked) =>
                      void handleToggle(id, checked)
                    }
                    disabled={readOnly || isLastEnabled}
                    aria-label={t("settings.providers.toggleLabel", {
                      defaultValue: "Include {{name}} in browsing",
                      name: label,
                    })}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
