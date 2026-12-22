import { useEffect, useCallback } from "react";
import { useAppStore } from "@/store/useAppStore";
import { useLanguageStore } from "@/store/useLanguageStore";
import { listenForSettingChanges, listenForUserMetadataChanges } from "@/services/settingsSync";
import { type SupportedLanguage } from "@/i18n";
import { useTranslation } from "react-i18next";
import { useFileWatcher, type FileWatcherEvent } from "./useFileWatcher";
import { useRefreshOnWatchResume } from "./useRefreshOnWatchResume";
import { useEffectiveHighContrast } from "./useHighContrast";
import { isLiveRefreshOn } from "@/types";
import { isTauri } from "@/utils/platform";
import { appZoom } from "@/commands/zoom";

/**
 * App initialization side effects:
 * - Language loading + app init
 * - Font scale CSS variable
 * - High contrast mode
 * - i18n language sync
 * - Settings and user metadata changed in another window
 * - Message restoration on view switch
 */
export function useAppInitialization(deps: {
  isMessagesView: boolean;
}) {
  const { i18n: i18nInstance } = useTranslation();
  const { language, loadLanguage } = useLanguageStore();

  const initializeApp = useAppStore((s) => s.initializeApp);
  const reloadCurrent = useAppStore((s) => s.reloadCurrent);
  const fontScale = useAppStore((s) => s.fontScale);
  const uiScale = useAppStore((s) => s.uiScale);
  const density = useAppStore((s) => s.density);
  const highContrast = useEffectiveHighContrast();
  // Desktop live refresh off (#820): the backend runs no watcher, so do not
  // listen either. The WebUI keeps its server's watcher.
  const watcherEnabled = useAppStore(
    (s) => s.watcherEnabled && (!isTauri() || isLiveRefreshOn(s.userMetadata))
  );
  const triggerSessionRefresh = useAppStore((s) => s.triggerSessionRefresh);

  const handleSessionChanged = useCallback(
    (event: FileWatcherEvent) => {
      triggerSessionRefresh(event.projectPath, event.sessionPath, event.journalAgeMs);
    },
    [triggerSessionRefresh]
  );

  // File watcher: auto-refresh when session files change on disk
  useFileWatcher({
    onSessionChanged: handleSessionChanged,
    enabled: watcherEnabled,
    debounceMs: 100,
  });
  useRefreshOnWatchResume(watcherEnabled);

  // Language loading + app initialization
  useEffect(() => {
    const initialize = async () => {
      try {
        await loadLanguage();
      } catch (error) {
        console.error("Failed to load language:", error);
      }
      try {
        await initializeApp();
      } catch (error) {
        console.error("Failed to initialize app:", error);
      }
    };
    initialize();
  }, [initializeApp, loadLanguage]);

  // Font scale CSS variable
  useEffect(() => {
    const scale = Number.isFinite(fontScale) ? fontScale / 100 : 1;
    document.documentElement.style.setProperty(
      "--app-font-scale",
      String(scale)
    );
  }, [fontScale]);

  // UI scale (OM-4): the persisted whole-interface scale, seeded into the
  // web view zoom at startup (once loadUpdateSettings lands it in the store)
  // and re-applied live whenever the Appearance setting changes. Desktop
  // only — in the WebUI the browser's own zoom owns the page.
  useEffect(() => {
    if (!isTauri()) return;
    const scale = Number.isFinite(uiScale) ? uiScale / 100 : 1;
    void appZoom.setLevel(scale).catch((error) => {
      console.warn("Failed to apply UI scale:", error);
    });
  }, [uiScale]);

  // High contrast mode: the user's choice, else the OS prefers-contrast setting
  useEffect(() => {
    document.documentElement.classList.toggle("high-contrast", highContrast);
  }, [highContrast]);

  // Interface density (OM-23): the comfortable look is a root class whose
  // CSS overrides the spacing/radius tokens and the browsing surfaces' row
  // geometry (see index.css). Seeded from the persisted setting at startup
  // (loadUpdateSettings runs inside initializeApp) and re-applied live.
  useEffect(() => {
    document.documentElement.classList.toggle(
      "density-comfortable",
      density === "comfortable"
    );
  }, [density]);

  // i18n language sync
  useEffect(() => {
    const handleLanguageChange = (lng: string) => {
      const currentLang = lng.startsWith("zh")
        ? lng.includes("TW") || lng.includes("HK")
          ? "zh-TW"
          : "zh-CN"
        : lng.split("-")[0];

      if (
        currentLang &&
        currentLang !== language &&
        ["en", "ko", "ja", "zh-CN", "zh-TW"].includes(currentLang)
      ) {
        useLanguageStore.setState({
          language: currentLang as SupportedLanguage,
        });
      }
    };

    i18nInstance.on("languageChanged", handleLanguageChange);
    return () => {
      i18nInstance.off("languageChanged", handleLanguageChange);
    };
  }, [language, i18nInstance]);

  // Settings and user metadata saved in another window (issue #656). The
  // theme is the ThemeProvider's own.
  useEffect(() => {
    const stopSettings = listenForSettingChanges((key, value) => {
      if (key === "language") useLanguageStore.getState().applySharedLanguage(value);
      else useAppStore.getState().applySharedSetting(key, value);
    });
    const stopMetadata = listenForUserMetadataChanges((metadata) =>
      useAppStore.getState().applySharedMetadata(metadata)
    );
    return () => {
      stopSettings();
      stopMetadata();
    };
  }, []);

  // Restore messages when switching back to the conversation screen with
  // nothing loaded. A reload of the place, not a navigation.
  useEffect(() => {
    if (!deps.isMessagesView) return;
    reloadCurrent("restore").catch((error) => {
      console.error("Failed to restore session messages:", error);
    });
  }, [deps.isMessagesView, reloadCurrent]);
}
