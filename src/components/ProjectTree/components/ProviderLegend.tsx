// src/components/ProjectTree/components/ProviderLegend.tsx
import { useTranslation } from "react-i18next";
import { ProviderMark } from "@/components/ui/providerMark";
import { getProviderLabel } from "../../../utils/providers";
import type { ProviderLegendEntry } from "./providerLegendUtils";

/**
 * The provider legend (OM-24): what each provider mark in the sidebar means.
 * Rows are derived from the projects actually in the tree (buildProviderLegend),
 * so the chart only ever explains marks on screen — one row per provider
 * present, with its mark, display name and project/session counts.
 */
export function ProviderLegend({ entries }: { entries: ProviderLegendEntry[] }) {
  const { t } = useTranslation();

  return (
    <div data-provider-legend>
      <p className="text-caption font-medium text-muted-foreground pb-2">
        {t("project.legend.title", "Provider legend")}
      </p>
      {entries.length === 0 ? (
        <p className="text-list text-muted-foreground">
          {t("project.legend.empty", "No providers in this list yet.")}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map((entry) => (
            <li key={entry.provider} className="flex items-center gap-2 text-list">
              <ProviderMark provider={entry.provider} decorative />
              <span className="flex-1 truncate">
                {entry.provider === "unknown"
                  ? t("project.providerUnknown", "Unknown provider")
                  : getProviderLabel((key, fallback) => t(key, fallback), entry.provider)}
              </span>
              <span className="tabular-nums text-caption text-muted-foreground">
                {t("project.legend.counts", {
                  projects: entry.projectCount,
                  sessions: entry.sessionCount,
                  defaultValue: `${entry.projectCount} projects · ${entry.sessionCount} sessions`,
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
