/**
 * Settings Slice
 *
 * Handles filter settings and update preferences. Saved preferences go
 * through `saveSetting`, which tells the app's other windows; a change made
 * in another window arrives through `applySharedSetting` (issue #656).
 */

import { storageAdapter } from "@/services/storage";
import { saveSetting } from "@/services/settingsSync";
import { toast } from "sonner";
import type { UpdateSettings } from "../../types/updateSettings";
import { DEFAULT_UPDATE_SETTINGS } from "../../types/updateSettings";
import type {
  SessionSortOrder,
  SessionEntrypointFilter,
} from "../../types/metadata.types";
import type { StateCreator } from "zustand";
import type { FullAppStore } from "./types";

// ============================================================================
// State Interface
// ============================================================================

export interface SettingsSliceState {
  excludeSidechain: boolean;
  showSystemMessages: boolean;
  fontScale: number;
  /**
   * Whole-interface scale in percent (OM-4), applied through the web view
   * zoom (`commands/zoom.ts`). Unlike the stepped zoom level it persists,
   * so a new window opens at the scale the user chose.
   */
  uiScale: number;
  /**
   * Interface density (OM-23): "compact" is the layout the app ships with;
   * "comfortable" is the roomier, rounder look — applied as a
   * `density-comfortable` class on the root element whose CSS overrides the
   * spacing/radius tokens and the browsing surfaces' row geometry.
   */
  density: UiDensity;
  /** null = never chosen: follow the OS prefers-contrast setting. */
  highContrast: boolean | null;
  updateSettings: UpdateSettings;
  sessionSortOrder: SessionSortOrder;
  sessionEntrypointFilter: SessionEntrypointFilter;
  /** Show each assistant message's token usage inline in its header (#570). */
  showInlineTokenUsage: boolean;
  /**
   * Long message text (over the collapse threshold) starts expanded (#574).
   * A message's own Show more / Show less choice still wins.
   */
  expandLongMessages: boolean;
  /**
   * The Providers surface's "Only detected" filter (OM-42): when on, the
   * provider list hides the providers detection never found. A view
   * preference only — it never changes a provider's enabled state.
   */
  providersOnlyDetected: boolean;
  /**
   * Sidebar section collapse (OM-56): the Library and Projects section
   * headers toggle their bodies; the choice persists like the other view
   * preferences. The collapsed rail is a separate layout and unaffected.
   */
  librarySectionCollapsed: boolean;
  projectsSectionCollapsed: boolean;
  /**
   * First-run onboarding (OM-50): null until the persisted value loads —
   * the first-run check must not fire on the pre-load default. True once
   * the user has finished or skipped the welcome tour; Help re-opens it
   * any time.
   */
  hasSeenOnboarding: boolean | null;
}

export interface SettingsSliceActions {
  setExcludeSidechain: (exclude: boolean) => void;
  setShowSystemMessages: (show: boolean) => void;
  setFontScale: (scale: number) => Promise<void>;
  setUiScale: (scale: number) => Promise<void>;
  setDensity: (density: UiDensity) => Promise<void>;
  setHighContrast: (enabled: boolean) => Promise<void>;
  loadUpdateSettings: () => Promise<void>;
  setUpdateSetting: <K extends keyof UpdateSettings>(
    key: K,
    value: UpdateSettings[K]
  ) => Promise<void>;
  skipVersion: (version: string) => Promise<void>;
  postponeUpdate: () => Promise<void>;
  setSessionSortOrder: (order: SessionSortOrder) => Promise<void>;
  setSessionEntrypointFilter: (filter: SessionEntrypointFilter) => Promise<void>;
  setShowInlineTokenUsage: (show: boolean) => Promise<void>;
  toggleInlineTokenUsage: () => void;
  setExpandLongMessages: (expand: boolean) => Promise<void>;
  toggleExpandLongMessages: () => void;
  setProvidersOnlyDetected: (only: boolean) => Promise<void>;
  setLibrarySectionCollapsed: (collapsed: boolean) => Promise<void>;
  setProjectsSectionCollapsed: (collapsed: boolean) => Promise<void>;
  setHasSeenOnboarding: (seen: boolean) => Promise<void>;
  /**
   * Apply preference `key` saved by another window (`settings.json` keys this
   * store holds): in memory only - that window saved it. Unknown keys and
   * malformed values change nothing.
   */
  applySharedSetting: (key: string, value: unknown) => void;
}

export type SettingsSlice = SettingsSliceState & SettingsSliceActions;

// ============================================================================
// Initial State
// ============================================================================

const DEFAULT_FONT_SCALE = 100;
const MIN_FONT_SCALE = 90;
const MAX_FONT_SCALE = 130;

const normalizeFontScale = (value: unknown): number => {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return DEFAULT_FONT_SCALE;
  }
  return Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, Math.round(value / 10) * 10));
};

export const DEFAULT_UI_SCALE = 100;
export const MIN_UI_SCALE = 80;
export const MAX_UI_SCALE = 150;
/** The scales the Appearance setting offers, smallest first. */
export const UI_SCALE_OPTIONS: readonly number[] = [
  80, 90, 100, 110, 120, 130, 140, 150,
];

export const normalizeUiScale = (value: unknown): number => {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return DEFAULT_UI_SCALE;
  }
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, Math.round(value / 10) * 10));
};

/** Interface density choices (OM-23); compact is the shipped layout. */
export type UiDensity = "compact" | "comfortable";
export const DEFAULT_UI_DENSITY: UiDensity = "compact";
export const UI_DENSITY_OPTIONS: readonly UiDensity[] = ["compact", "comfortable"];

export const normalizeUiDensity = (value: unknown): UiDensity =>
  value === "comfortable" ? "comfortable" : DEFAULT_UI_DENSITY;

const initialSettingsState: SettingsSliceState = {
  excludeSidechain: true,
  showSystemMessages: false,
  fontScale: DEFAULT_FONT_SCALE,
  uiScale: DEFAULT_UI_SCALE,
  density: DEFAULT_UI_DENSITY,
  highContrast: null,
  updateSettings: DEFAULT_UPDATE_SETTINGS,
  sessionSortOrder: "newest",
  sessionEntrypointFilter: "all",
  showInlineTokenUsage: false,
  expandLongMessages: false,
  providersOnlyDetected: false,
  librarySectionCollapsed: false,
  projectsSectionCollapsed: false,
  hasSeenOnboarding: null,
};

// ============================================================================
// Slice Creator
// ============================================================================

export const createSettingsSlice: StateCreator<
  FullAppStore,
  [],
  [],
  SettingsSlice
> = (set, get) => ({
  ...initialSettingsState,

  setExcludeSidechain: (exclude: boolean) => {
    set({ excludeSidechain: exclude });
    // Refresh current project and session when filter changes.
    // `reloadProjectSessions`, not `selectProject`: the latter nulls
    // `selectedSession`, which turns the `selectSession` below into a fresh
    // load instead of an in-place reload — wiping the subagent stack,
    // pagination and search index.
    const { selectedProject, selectedSession } = get();
    if (selectedProject) {
      get().reloadProjectSessions(selectedProject);
    }
    if (selectedSession) {
      void get().reloadCurrent("filter");
    }
  },

  setShowSystemMessages: (show: boolean) => {
    set({ showSystemMessages: show });
    // Refresh current session when filter changes
    const { selectedSession } = get();
    if (selectedSession) {
      void get().reloadCurrent("filter");
    }
  },

  setFontScale: async (scale: number) => {
    const normalizedScale = normalizeFontScale(scale);
    set({ fontScale: normalizedScale });

    try {
      await saveSetting("fontScale", normalizedScale);
    } catch (error) {
      // Intentionally non-blocking: font scale is already applied in-memory for current session.
      console.warn("Failed to save font scale:", error);
    }
  },

  setUiScale: async (scale: number) => {
    const normalizedScale = normalizeUiScale(scale);
    set({ uiScale: normalizedScale });

    try {
      await saveSetting("uiScale", normalizedScale);
    } catch (error) {
      // Intentionally non-blocking: the scale is already applied in-memory for current session.
      console.warn("Failed to save UI scale:", error);
    }
  },

  setDensity: async (density: UiDensity) => {
    const normalizedDensity = normalizeUiDensity(density);
    set({ density: normalizedDensity });

    try {
      await saveSetting("density", normalizedDensity);
    } catch (error) {
      // Intentionally non-blocking: the density is already applied in-memory for current session.
      console.warn("Failed to save UI density:", error);
    }
  },

  setHighContrast: async (enabled: boolean) => {
    set({ highContrast: enabled });

    try {
      await saveSetting("highContrast", enabled);
    } catch (error) {
      // Intentionally non-blocking: contrast mode is already applied in-memory for current session.
      console.warn("Failed to save high contrast setting:", error);
    }
  },

  loadUpdateSettings: async () => {
    try {
      const store = await storageAdapter.load("settings.json", {
        autoSave: false,
        defaults: {},
      });
      const savedSettings = await store.get<UpdateSettings>("updateSettings");
      if (savedSettings) {
        set({
          updateSettings: { ...DEFAULT_UPDATE_SETTINGS, ...savedSettings },
        });
      }

      // Load session sort order
      const savedSortOrder = await store.get<SessionSortOrder>("sessionSortOrder");
      if (savedSortOrder) {
        set({ sessionSortOrder: savedSortOrder });
      }

      // Load session source (entrypoint) filter
      const savedEntrypointFilter = await store.get<SessionEntrypointFilter>(
        "sessionEntrypointFilter"
      );
      if (savedEntrypointFilter) {
        set({ sessionEntrypointFilter: savedEntrypointFilter });
      }

      const savedFontScale = await store.get<number>("fontScale");
      const savedUiScale = await store.get<number>("uiScale");
      const savedDensity = await store.get<string>("density");
      const savedHighContrast = await store.get<boolean>("highContrast");
      const savedInlineTokenUsage = await store.get<boolean>("showInlineTokenUsage");
      const savedExpandLongMessages = await store.get<boolean>("expandLongMessages");
      const savedProvidersOnlyDetected = await store.get<boolean>("providersOnlyDetected");
      const savedLibrarySectionCollapsed = await store.get<boolean>("librarySectionCollapsed");
      const savedProjectsSectionCollapsed = await store.get<boolean>("projectsSectionCollapsed");
      const savedHasSeenOnboarding = await store.get<boolean>("hasSeenOnboarding");
      set({
        fontScale: normalizeFontScale(savedFontScale),
        uiScale: normalizeUiScale(savedUiScale),
        density: normalizeUiDensity(savedDensity),
        highContrast: typeof savedHighContrast === "boolean" ? savedHighContrast : null,
        showInlineTokenUsage: savedInlineTokenUsage === true,
        expandLongMessages: savedExpandLongMessages === true,
        providersOnlyDetected: savedProvidersOnlyDetected === true,
        librarySectionCollapsed: savedLibrarySectionCollapsed === true,
        projectsSectionCollapsed: savedProjectsSectionCollapsed === true,
        hasSeenOnboarding: savedHasSeenOnboarding === true,
      });
    } catch (error) {
      console.warn("Failed to load persisted settings:", error);
    }
  },

  setUpdateSetting: async <K extends keyof UpdateSettings>(
    key: K,
    value: UpdateSettings[K]
  ) => {
    const { updateSettings } = get();
    const newSettings = { ...updateSettings, [key]: value };
    set({ updateSettings: newSettings });

    try {
      await saveSetting("updateSettings", newSettings);
    } catch (error) {
      console.warn("Failed to save update settings:", error);
    }
  },

  skipVersion: async (version: string) => {
    const { updateSettings, setUpdateSetting } = get();
    if (!updateSettings.skippedVersions.includes(version)) {
      await setUpdateSetting("skippedVersions", [
        ...updateSettings.skippedVersions,
        version,
      ]);
    }
  },

  postponeUpdate: async () => {
    const { setUpdateSetting } = get();
    await setUpdateSetting("lastPostponedAt", Date.now());
  },

  setSessionSortOrder: async (order: SessionSortOrder) => {
    set({ sessionSortOrder: order });

    try {
      await saveSetting("sessionSortOrder", order);
    } catch (error) {
      console.error("Failed to save session sort order:", error);
      toast.error("Failed to save session sort order");
    }
  },

  setSessionEntrypointFilter: async (filter: SessionEntrypointFilter) => {
    set({ sessionEntrypointFilter: filter });

    try {
      await saveSetting("sessionEntrypointFilter", filter);
    } catch (error) {
      console.error("Failed to save session source filter:", error);
      toast.error("Failed to save session source filter");
    }
  },

  setShowInlineTokenUsage: async (show: boolean) => {
    set({ showInlineTokenUsage: show });

    try {
      await saveSetting("showInlineTokenUsage", show);
    } catch (error) {
      // Intentionally non-blocking: the display is already applied in-memory for this session.
      console.warn("Failed to save inline token usage setting:", error);
    }
  },

  toggleInlineTokenUsage: () => {
    void get().setShowInlineTokenUsage(!get().showInlineTokenUsage);
  },

  setExpandLongMessages: async (expand: boolean) => {
    set({ expandLongMessages: expand });

    try {
      await saveSetting("expandLongMessages", expand);
    } catch (error) {
      // Intentionally non-blocking: the display is already applied in-memory for this session.
      console.warn("Failed to save long message expand setting:", error);
    }
  },

  toggleExpandLongMessages: () => {
    void get().setExpandLongMessages(!get().expandLongMessages);
  },

  setProvidersOnlyDetected: async (only: boolean) => {
    set({ providersOnlyDetected: only });

    try {
      await saveSetting("providersOnlyDetected", only);
    } catch (error) {
      // Intentionally non-blocking: the filter is already applied in-memory for this session.
      console.warn("Failed to save providers-only-detected setting:", error);
    }
  },

  setLibrarySectionCollapsed: async (collapsed: boolean) => {
    set({ librarySectionCollapsed: collapsed });

    try {
      await saveSetting("librarySectionCollapsed", collapsed);
    } catch (error) {
      // Intentionally non-blocking: the section is already toggled in-memory.
      console.warn("Failed to save library section collapse setting:", error);
    }
  },

  setProjectsSectionCollapsed: async (collapsed: boolean) => {
    set({ projectsSectionCollapsed: collapsed });

    try {
      await saveSetting("projectsSectionCollapsed", collapsed);
    } catch (error) {
      // Intentionally non-blocking: the section is already toggled in-memory.
      console.warn("Failed to save projects section collapse setting:", error);
    }
  },

  setHasSeenOnboarding: async (seen: boolean) => {
    set({ hasSeenOnboarding: seen });

    try {
      await saveSetting("hasSeenOnboarding", seen);
    } catch (error) {
      // Intentionally non-blocking: the tour is already dismissed in-memory.
      console.warn("Failed to save onboarding setting:", error);
    }
  },

  applySharedSetting: (key: string, value: unknown) => {
    switch (key) {
      case "fontScale":
        set({ fontScale: normalizeFontScale(value) });
        return;
      case "uiScale":
        set({ uiScale: normalizeUiScale(value) });
        return;
      case "density":
        set({ density: normalizeUiDensity(value) });
        return;
      case "highContrast":
        set({ highContrast: typeof value === "boolean" ? value : null });
        return;
      case "showInlineTokenUsage":
        set({ showInlineTokenUsage: value === true });
        return;
      case "expandLongMessages":
        set({ expandLongMessages: value === true });
        return;
      case "providersOnlyDetected":
        set({ providersOnlyDetected: value === true });
        return;
      case "librarySectionCollapsed":
        set({ librarySectionCollapsed: value === true });
        return;
      case "projectsSectionCollapsed":
        set({ projectsSectionCollapsed: value === true });
        return;
      case "hasSeenOnboarding":
        set({ hasSeenOnboarding: value === true });
        return;
      case "sessionSortOrder":
        if (value === "newest" || value === "oldest") set({ sessionSortOrder: value });
        return;
      case "sessionEntrypointFilter":
        if (value === "all" || value === "cli" || value === "vscode" || value === "desktop") {
          set({ sessionEntrypointFilter: value });
        }
        return;
      case "updateSettings":
        if (value !== null && typeof value === "object") {
          set({ updateSettings: { ...DEFAULT_UPDATE_SETTINGS, ...(value as Partial<UpdateSettings>) } });
        }
        return;
      case "claudePath":
        // Another window chose another Claude folder: list its projects here too.
        if (typeof value === "string" && value !== get().claudePath) {
          set({ claudePath: value });
          void get().scanProjects();
        }
        return;
    }
  },
});
