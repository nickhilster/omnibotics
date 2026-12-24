/**
 * AppearanceSection Component
 *
 * The Appearance settings surface (OM-7 + OM-4): the app's theme choice and
 * its whole-interface scale, side by side in Settings. Before this section
 * the theme's only control was a radio submenu buried in the header gear
 * dropdown — which itself did not scroll, so on a short window the Theme
 * group could be off-screen entirely — and the interface scale existed only
 * as transient View-menu zoom steps that reset every launch.
 *
 * The controls write to the state that already owns them: the theme goes
 * through ThemeProvider (no second theme state), the scale through the
 * settings slice's `uiScale`, which `useAppInitialization` applies to the
 * web view zoom at startup and on change, and the density (OM-23) through
 * the slice's `density`, applied as the root `density-comfortable` class.
 */

import { useTranslation } from "react-i18next";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { ChevronDown, ChevronRight, Palette } from "lucide-react";
import { useTheme, type Theme } from "@/contexts/theme";
import { useAppStore } from "@/store/useAppStore";
import { UI_DENSITY_OPTIONS, UI_SCALE_OPTIONS } from "@/store/slices/settingsSlice";

interface AppearanceSectionProps {
  isExpanded: boolean;
  onToggle: (open: boolean) => void;
  readOnly?: boolean;
}

const THEME_OPTIONS: { value: Theme; labelKey: string; fallback: string }[] = [
  { value: "light", labelKey: "common.settings.theme.light", fallback: "Light" },
  { value: "dark", labelKey: "common.settings.theme.dark", fallback: "Dark" },
  { value: "system", labelKey: "common.settings.theme.system", fallback: "System" },
];

export function AppearanceSection({
  isExpanded,
  onToggle,
  readOnly = false,
}: AppearanceSectionProps) {
  const { t } = useTranslation();

  return (
    <Collapsible open={isExpanded} onOpenChange={onToggle} className="w-full">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex items-center justify-between w-full p-4 text-left hover:bg-muted/30 transition-colors"
        >
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-primary shrink-0" />
            <div>
              <h3 className="text-body font-medium text-foreground">
                {t("settings.appearance.title", "Appearance")}
              </h3>
              <p className="text-list text-muted-foreground">
                {t(
                  "settings.appearance.description",
                  "Theme, interface scale and density for this app. All apply immediately and are kept for the next launch."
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
        <AppearanceControls readOnly={readOnly} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The theme + scale controls. Split from the section shell so the theme
 * context is only consumed once the section is opened (the collapsible
 * content is unmounted while closed) — the shell renders anywhere the
 * settings manager does, opened or not.
 */
function AppearanceControls({ readOnly = false }: { readOnly?: boolean }) {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  const uiScale = useAppStore((s) => s.uiScale);
  const setUiScale = useAppStore((s) => s.setUiScale);
  const density = useAppStore((s) => s.density);
  const setDensity = useAppStore((s) => s.setDensity);

  return (
        <div className="p-4 pt-0 space-y-4 border-t border-border/40">
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
            <div>
              <p className="text-body font-medium text-foreground">
                {t("settings.appearance.theme", "Theme")}
              </p>
              <p className="text-list text-muted-foreground">
                {t(
                  "settings.appearance.themeDescription",
                  "System follows your operating system's light or dark setting."
                )}
              </p>
            </div>
            <Segmented
              aria-label={t("settings.appearance.theme", "Theme")}
              value={theme}
              onValueChange={(value) => {
                if (value === "light" || value === "dark" || value === "system") {
                  void setTheme(value);
                }
              }}
            >
              {THEME_OPTIONS.map(({ value, labelKey, fallback }) => (
                <SegmentedItem key={value} value={value} disabled={readOnly}>
                  {t(labelKey, fallback)}
                </SegmentedItem>
              ))}
            </Segmented>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-body font-medium text-foreground">
                {t("settings.appearance.uiScale", "UI Scale")}
              </p>
              <p className="text-list text-muted-foreground">
                {t(
                  "settings.appearance.uiScaleDescription",
                  "Scales the whole interface, text included — the fix for a display where everything renders small."
                )}
              </p>
            </div>
            <Segmented
              aria-label={t("settings.appearance.uiScale", "UI Scale")}
              value={String(uiScale)}
              onValueChange={(value) => {
                const next = Number(value);
                if (Number.isFinite(next)) {
                  void setUiScale(next);
                }
              }}
              className="flex flex-wrap"
            >
              {UI_SCALE_OPTIONS.map((option) => {
                // format-guard: not-a-share — UI scale (80-150), may exceed 100%
                const label = `${option}%`;
                return (
                  <SegmentedItem
                    key={option}
                    value={String(option)}
                    disabled={readOnly}
                  >
                    {label}
                  </SegmentedItem>
                );
              })}
            </Segmented>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-body font-medium text-foreground">
                {t("settings.appearance.density", "Density")}
              </p>
              <p className="text-list text-muted-foreground">
                {t(
                  "settings.appearance.densityDescription",
                  "Comfortable gives lists, rows and cards more room and rounder corners. Compact is the tighter layout the app ships with."
                )}
              </p>
            </div>
            <Segmented
              aria-label={t("settings.appearance.density", "Density")}
              value={density}
              onValueChange={(value) => {
                if (value === "compact" || value === "comfortable") {
                  void setDensity(value);
                }
              }}
            >
              {UI_DENSITY_OPTIONS.map((option) => (
                <SegmentedItem key={option} value={option} disabled={readOnly}>
                  {t(
                    option === "comfortable"
                      ? "settings.appearance.densityComfortable"
                      : "settings.appearance.densityCompact",
                    option === "comfortable" ? "Comfortable" : "Compact"
                  )}
                </SegmentedItem>
              ))}
            </Segmented>
          </div>
        </div>
  );
}
