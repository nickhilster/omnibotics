import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { Settings, RefreshCw, LoaderCircle, Blocks, Palette } from "lucide-react";

import { cn } from "@/lib/utils";

import { useEffect, useState } from "react";
import type { UseUpdaterReturn } from "@/hooks/useUpdater";
import { OPEN_PREFERENCES_EVENT } from "@/commands/appEvents";
import { openSettingsSection } from "@/components/SettingsManager/settingsNavigation";
import { useAnalyticsNavigation } from "@/hooks/analytics/useAnalyticsNavigation";
import { useTranslation } from "react-i18next";
import { DesktopOnly } from "@/contexts/platform";
import { ThemeMenuGroup } from "./ThemeMenuGroup";
import { LanguageMenuGroup } from "./LanguageMenuGroup";
import { FilterMenuGroup } from "./FilterMenuGroup";
import { ViewMenuGroup } from "./ViewMenuGroup";
import { FontMenuGroup } from "./FontMenuGroup";
import { AccessibilityMenuGroup } from "./AccessibilityMenuGroup";

interface SettingDropdownProps {
  updater: UseUpdaterReturn;
}

/**
 * The gear menu: app preferences only (plan T7, D8) - links into the app
 * settings (Providers), message filters, view, font, accessibility, theme,
 * language, and on the desktop the app's own update check. The Claude Code
 * tools (Settings Manager, Archive) live in the sidebar library and the ⌘K
 * palette; changing the Claude folder lives on the Claude Code settings
 * page (OM-39); feedback is the sidebar's help button and a palette
 * command (§6).
 *
 * The `app.preferences` command (Settings… ⌘, in the app menu, and the
 * palette) opens it through `OPEN_PREFERENCES_EVENT`.
 */
export const SettingDropdown = ({ updater }: SettingDropdownProps) => {
  const { t } = useTranslation();
  const { switchToSettings } = useAnalyticsNavigation();

  const isCheckingForUpdates = updater.state.isChecking;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const openMenu = () => setOpen(true);
    window.addEventListener(OPEN_PREFERENCES_EVENT, openMenu);
    return () => window.removeEventListener(OPEN_PREFERENCES_EVENT, openMenu);
  }, []);

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            id="app-settings-button"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer relative text-muted-foreground hover:text-foreground hover:bg-muted"
            aria-label={t("common.settings.title")}
          >
            <Settings className="w-4 h-4" />
            {isCheckingForUpdates && (
              <LoaderCircle className="absolute -top-1 -right-1 w-3.5 h-3.5 animate-spin text-info" />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>{t('common.settings.title')}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {/* The app-settings links lead the menu (OM-40): Appearance —
              theme, scale, density — and Providers, the all-providers
              entry. Both deep-link into Settings with their section
              expanded on arrival. Changing the Claude folder is not here
              (OM-39): it is Claude-specific, and lives on the Claude Code
              settings page. */}
          <DropdownMenuItem
            onClick={() => {
              openSettingsSection("appearance");
              switchToSettings();
            }}
          >
            <Palette className="mr-2 h-4 w-4 text-foreground" />
            <span>{t('settings.appearance.title')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              openSettingsSection("providers");
              switchToSettings();
            }}
          >
            <Blocks className="mr-2 h-4 w-4 text-foreground" />
            <span>{t('settings.providers.title')}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <FilterMenuGroup />

          <DropdownMenuSeparator />
          <ViewMenuGroup />

          <DropdownMenuSeparator />
          <FontMenuGroup />

          <DropdownMenuSeparator />
          <AccessibilityMenuGroup />

          <DropdownMenuSeparator />
          <ThemeMenuGroup />

          <DropdownMenuSeparator />
          <LanguageMenuGroup />

          <DesktopOnly>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                window.dispatchEvent(new Event('manual-update-check'));
              }}
              disabled={updater.state.isChecking}
            >
              <RefreshCw
                className={cn(
                  "mr-2 h-4 w-4 text-foreground",
                  updater.state.isChecking && "animate-spin"
                )}
              />
              {updater.state.isChecking
                ? t('common.settings.checking')
                : t('common.settings.checkUpdate')}
            </DropdownMenuItem>
          </DesktopOnly>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
};
