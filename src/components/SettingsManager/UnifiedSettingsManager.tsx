/**
 * UnifiedSettingsManager Component
 *
 * Refactored settings manager with improved UX:
 * - Sidebar for scope switching (always visible)
 * - Integrated preset panel
 * - Accordion sections for settings
 * - MCP servers as a section, not a tab
 */

import * as React from "react";
import { usePendingLoad } from "@/hooks/usePendingLoad";
import { useTranslation } from "react-i18next";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/loading";
import { Card } from "@/components/ui/card";
import { RefreshCw, FolderTree, Folder, Archive, ChevronRight } from "lucide-react";
import { useMCPServers } from "@/hooks/useMCPServers";
import { useAnalyticsNavigation } from "@/hooks/analytics/useAnalyticsNavigation";
import { useModal } from "@/contexts/modal";
import { useAppStore } from "@/store/useAppStore";
import type { SettingsArea } from "@/store/slices/navigationSlice";
import type {
  AllSettingsResponse,
  SettingsScope,
  ClaudeCodeSettings,
  MCPServerConfig,
  MCPSource,
} from "@/types";
import { SettingsSidebar } from "./sidebar/SettingsSidebar";
import { SettingsEditorPane } from "./editor/SettingsEditorPane";
import { SettingsScopeLine } from "./SettingsScopeLine";
import { SettingsDiagnosticsPanel } from "./dialogs/SettingsDiagnosticsPanel";
import { ProvidersSection } from "./sections/ProvidersSection";
import { AppearanceSection } from "./sections/AppearanceSection";
import { CustomDirectoriesSection } from "./sections/CustomDirectoriesSection";
import { ClaudeAiExportsSection } from "./sections/ClaudeAiExportsSection";
import { WslSection } from "./sections/WslSection";
import { SessionResumeSection } from "./sections/SessionResumeSection";
import { AboutSection } from "./sections/AboutSection";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { CLAUDE_PROVIDER_SETTINGS_KEY, placeNameKey } from "@/navigation/placeNames";
import {
  OPEN_SETTINGS_SECTION_EVENT,
  consumeRequestedSettingsSection,
} from "./settingsNavigation";
import { scrollBehavior } from "@/utils/motion";

export type ActivePanel = "editor" | "diagnostics";

/**
 * The Settings place's area type lives with the navigation slice, which
 * holds the current area (OM-39) so the content header can describe the
 * area on screen; re-exported here for existing importers.
 */
export type { SettingsArea };

// ============================================================================
// Types
// ============================================================================

interface UnifiedSettingsManagerProps {
  projectPath?: string;
  className?: string;
}

export interface SettingsManagerContextValue {
  // Settings state
  allSettings: AllSettingsResponse | null;
  activeScope: SettingsScope;
  setActiveScope: (scope: SettingsScope) => void;
  currentSettings: ClaudeCodeSettings;
  isReadOnly: boolean;
  projectPath?: string;
  setProjectPath: (path: string | undefined) => void;

  // Panel state
  activePanel: ActivePanel;
  setActivePanel: (panel: ActivePanel) => void;

  // Pending changes state (for dirty tracking across components)
  pendingSettings: ClaudeCodeSettings | null;
  setPendingSettings: React.Dispatch<React.SetStateAction<ClaudeCodeSettings | null>>;
  hasUnsavedChanges: boolean;

  // MCP state
  mcpServers: {
    userClaudeJson: Record<string, MCPServerConfig>;
    localClaudeJson: Record<string, MCPServerConfig>;
    userSettings: Record<string, MCPServerConfig>;
    userMcpFile: Record<string, MCPServerConfig>;
    projectMcpFile: Record<string, MCPServerConfig>;
  };
  saveMCPServers: (source: MCPSource, servers: Record<string, MCPServerConfig>, targetProjectPath?: string) => Promise<void>;

  // Actions
  loadSettings: () => Promise<void>;
  saveSettings: (settings: ClaudeCodeSettings, targetScope?: SettingsScope, targetProjectPath?: string) => Promise<void>;
}

// Create context
// eslint-disable-next-line react-refresh/only-export-components
export const SettingsManagerContext = React.createContext<SettingsManagerContextValue | null>(null);

// Hook to use context
// eslint-disable-next-line react-refresh/only-export-components
export const useSettingsManager = () => {
  const context = React.useContext(SettingsManagerContext);
  if (!context) {
    throw new Error("useSettingsManager must be used within UnifiedSettingsManager");
  }
  return context;
};

export const UnifiedSettingsManager: React.FC<UnifiedSettingsManagerProps> = ({
  projectPath: initialProjectPath,
  className,
}) => {
  const { t } = useTranslation();
  const { switchToArchive } = useAnalyticsNavigation();
  const { openModal } = useModal();
  const serverReadOnly = useAppStore((state) => state.isServerReadOnly);
  // The current area is navigation state (OM-39): the content header reads
  // it too, so its subtitle can describe the area actually on screen.
  const settingsArea = useAppStore((state) => state.settingsArea);
  const setSettingsArea = useAppStore((state) => state.setSettingsArea);

  // Settings state
  const [allSettings, setAllSettings] = React.useState<AllSettingsResponse | null>(null);
  const [activeScope, setActiveScope] = React.useState<SettingsScope>("user");
  const [isLoading, setIsLoading] = React.useState(true);
  usePendingLoad(isLoading);
  const [error, setError] = React.useState<string | null>(null);

  // Project path state - allows changing project within the component
  const [projectPath, setProjectPath] = React.useState<string | undefined>(initialProjectPath);
  const [loadedProjectPath, setLoadedProjectPath] = React.useState<string | undefined>();
  const selectedProjectRef = React.useRef(projectPath);
  React.useLayoutEffect(() => {
    selectedProjectRef.current = projectPath;
  }, [projectPath]);
  const settingsRequestRef = React.useRef(0);
  const settingsLoading = isLoading || loadedProjectPath !== projectPath;

  // Panel state
  const [activePanel, setActivePanel] = React.useState<ActivePanel>("editor");
  const [isAppearanceExpanded, setIsAppearanceExpanded] = React.useState(false);
  const [isProvidersExpanded, setIsProvidersExpanded] = React.useState(false);
  const [isCustomDirsExpanded, setIsCustomDirsExpanded] = React.useState(false);
  const [isClaudeAiExportsExpanded, setIsClaudeAiExportsExpanded] = React.useState(false);
  const [isSessionResumeExpanded, setIsSessionResumeExpanded] = React.useState(false);
  const [isAboutExpanded, setIsAboutExpanded] = React.useState(false);
  const [isWslExpanded, setIsWslExpanded] = React.useState(false);

  // Pending changes state (shared across components for dirty tracking)
  const [pendingSettings, setPendingSettings] = React.useState<ClaudeCodeSettings | null>(null);
  const [editorDirty, setEditorDirty] = React.useState(false);

  // Sync with initial prop if it changes
  React.useEffect(() => {
    setProjectPath(initialProjectPath);
  }, [initialProjectPath]);

  // MCP servers hook
  const {
    userClaudeJson: mcpUserClaudeJson,
    localClaudeJson: mcpLocalClaudeJson,
    userSettings: mcpUserSettings,
    userMcpFile: mcpUserMcpFile,
    projectMcpFile: mcpProjectMcpFile,
    saveMCPServers,
  } = useMCPServers(projectPath);

  // Load settings
  const loadSettings = React.useCallback(async () => {
    // A save started under a previous project can finish after selection moves.
    // Its refresh must not cancel the current selection's request generation.
    if (selectedProjectRef.current !== projectPath) return;
    const request = ++settingsRequestRef.current;
    const ownsSelection = () => request === settingsRequestRef.current && selectedProjectRef.current === projectPath;
    try {
      setIsLoading(true);
      setError(null);
      const settingsResult = await api<AllSettingsResponse>("get_all_settings", { projectPath });
      if (ownsSelection()) {
        setAllSettings(settingsResult);
        setLoadedProjectPath(projectPath);
      }
    } catch (err) {
      if (ownsSelection()) {
        setError(String(err));
        setLoadedProjectPath(projectPath);
      }
    } finally {
      if (ownsSelection()) setIsLoading(false);
    }
  }, [projectPath]);

  React.useEffect(() => {
    loadSettings();
    return () => { settingsRequestRef.current += 1; };
  }, [loadSettings]);

  // Parse current settings
  const currentSettings: ClaudeCodeSettings = React.useMemo(() => {
    const content = allSettings?.[activeScope] ?? null;
    if (!content) return {};
    try {
      return JSON.parse(content) as ClaudeCodeSettings;
    } catch {
      return {};
    }
  }, [allSettings, activeScope]);

  // Save settings (optionally to a specific target scope and project)
  const saveSettings = React.useCallback(
    async (newSettings: ClaudeCodeSettings, targetScope?: SettingsScope, targetProjectPath?: string) => {
      const scope = targetScope ?? activeScope;
      const effectiveProjectPath = targetProjectPath ?? projectPath;
      if (scope !== "user" && !effectiveProjectPath) {
        throw new Error("Project path is required for non-user scope settings");
      }
      try {
        await api("save_settings", {
          scope,
          content: JSON.stringify(newSettings, null, 2),
          projectPath: scope !== "user" ? effectiveProjectPath : undefined,
        });
        await loadSettings();
      } catch (err) {
        // Callers (editor pane, preset panel) render the failure inline.
        console.error("Failed to save settings:", err);
        throw err;
      }
    },
    [activeScope, projectPath, loadSettings]
  );

  const isReadOnly = serverReadOnly || activeScope === "managed";

  // Check if there are unsaved changes
  const hasUnsavedChanges = React.useMemo(() => {
    if (!pendingSettings) return false;
    return JSON.stringify(pendingSettings) !== JSON.stringify(currentSettings);
  }, [pendingSettings, currentSettings]);

  // A pending snapshot belongs to this scope AND project, even if it was clean.
  React.useEffect(() => {
    setPendingSettings(null);
  }, [activeScope, projectPath]);

  // Listen for open-settings-section events to expand and scroll to target card
  React.useEffect(() => {
    const handleTarget = (sectionId: string) => {
      if (sectionId === "claude-code") {
        setSettingsArea("claude");
        setTimeout(() => {
          document
            .getElementById("provider-settings-claude")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      if (sectionId === "appearance") {
        setSettingsArea("app");
        setIsAppearanceExpanded(true);
        setTimeout(() => {
          document
            .getElementById("appearance-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      if (sectionId === "providers") {
        setSettingsArea("app");
        setIsProvidersExpanded(true);
        setTimeout(() => {
          document
            .getElementById("providers-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      if (sectionId === "session-resume") {
        setSettingsArea("app");
        setIsSessionResumeExpanded(true);
        setTimeout(() => {
          document
            .getElementById("session-resume-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      if (sectionId === "about") {
        setSettingsArea("app");
        setIsAboutExpanded(true);
        setTimeout(() => {
          document
            .getElementById("about-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      // The Claude page's own sections (OM-40): a deep link lands on the
      // Claude area with the asked-for card expanded, the same rule the
      // app area's sections follow — no section is a second-class target.
      if (sectionId === "custom-directories") {
        setSettingsArea("claude");
        setIsCustomDirsExpanded(true);
        setTimeout(() => {
          document
            .getElementById("custom-directories-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      if (sectionId === "claude-ai-exports") {
        setSettingsArea("claude");
        setIsClaudeAiExportsExpanded(true);
        setTimeout(() => {
          document
            .getElementById("claude-ai-exports-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
      if (sectionId === "wsl") {
        setSettingsArea("claude");
        setIsWslExpanded(true);
        setTimeout(() => {
          document
            .getElementById("wsl-settings")
            ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }, 100);
      }
    };

    // Consume any pending navigation target requested before mount
    const pending = consumeRequestedSettingsSection();
    if (pending) {
      handleTarget(pending);
    }

    // Consume the request here too, so it doesn't reopen the section on a
    // later, unrelated mount.
    const handleOpenSection = (e: Event) => {
      consumeRequestedSettingsSection();
      handleTarget((e as CustomEvent<string>).detail);
    };
    window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, handleOpenSection);
    return () => {
      window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, handleOpenSection);
    };
    // setSettingsArea is the store's stable action; the section expanders
    // are this mount's own state setters, likewise stable.
  }, [setSettingsArea]);

  // Context value
  const contextValue: SettingsManagerContextValue = React.useMemo(
    () => ({
      allSettings,
      activeScope,
      setActiveScope,
      currentSettings,
      isReadOnly,
      projectPath,
      setProjectPath,
      activePanel,
      setActivePanel,
      pendingSettings,
      setPendingSettings,
      hasUnsavedChanges,
      mcpServers: {
        userClaudeJson: mcpUserClaudeJson,
        localClaudeJson: mcpLocalClaudeJson,
        userSettings: mcpUserSettings,
        userMcpFile: mcpUserMcpFile,
        projectMcpFile: mcpProjectMcpFile,
      },
      saveMCPServers,
      loadSettings,
      saveSettings,
    }),
    [
      allSettings,
      activeScope,
      currentSettings,
      isReadOnly,
      projectPath,
      activePanel,
      pendingSettings,
      hasUnsavedChanges,
      mcpUserClaudeJson,
      mcpLocalClaudeJson,
      mcpUserSettings,
      mcpUserMcpFile,
      mcpProjectMcpFile,
      saveMCPServers,
      loadSettings,
      saveSettings,
    ]
  );

  // Available scopes
  const availableScopes = React.useMemo(() => {
    if (!allSettings) {
      return { user: false, project: false, local: false, managed: false };
    }
    return {
      user: allSettings.user !== null,
      project: allSettings.project !== null,
      local: allSettings.local !== null,
      managed: allSettings.managed !== null,
    };
  }, [allSettings]);

  return (
    <SettingsManagerContext.Provider value={contextValue}>
      {/* The page scrolls as a whole while sidebar and editor stack (narrow
          container); side by side, the editor scrolls inside itself. Root is
          the size container so the content below can switch on its width. */}
      <div className={`@container flex flex-col overflow-y-auto ${className || ""}`}>
        {/* Archive Manager Link (mobile access point) */}
        <button
          type="button"
          onClick={switchToArchive}
          className="flex items-center gap-3 p-3 mb-4 rounded-lg border border-border/50 bg-card hover:bg-muted/50 transition-colors text-left w-full md:hidden"
        >
          <div className="w-8 h-8 rounded-md bg-accent/10 flex items-center justify-center shrink-0">
            <Archive className="w-4 h-4 text-accent" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-body font-medium">{t(placeNameKey("archive"))}</p>
            <p className="text-list text-muted-foreground">{t("archive.settings.linkDescription")}</p>
          </div>
          <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
        </button>

        {/* Area switch (OM-19) — the page title is rendered by the layout
            header above. "App settings" is the place's home; the Claude Code
            page holds that provider's editor, its scope line and toolbar. */}
        <div className="flex flex-wrap items-center gap-2 mb-4 shrink-0">
          <Segmented
            value={settingsArea}
            onValueChange={(value) => setSettingsArea(value as SettingsArea)}
            aria-label={t("settings.area.label")}
          >
            <SegmentedItem value="app">{t("settings.area.app")}</SegmentedItem>
            <SegmentedItem value="claude">{t("settings.area.claude")}</SegmentedItem>
          </Segmented>
        </div>

        {/* The Claude page's toolbar and write-scope line stay mounted while
            its settings load, as they did when the editor was the whole
            page: the line is the user's only view of an in-flight load. */}
        {settingsArea === "claude" && (
          <>
            <div className="flex flex-wrap items-center justify-end gap-2 mb-4 shrink-0">
              <div className="flex items-center gap-2">
                {/* Changing the Claude folder is Claude-page business
                    (OM-39): it left the global gear menu, and this page —
                    the folder's own context — is where it lives now. The
                    folder-picker modal and its logic are unchanged. */}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openModal("folderSelector", { mode: "change" })}
                >
                  <Folder className="h-4 w-4 mr-2" />
                  <span className="hidden sm:inline">{t("common.settings.changeFolder")}</span>
                </Button>
                <Button
                  variant={activePanel === "diagnostics" ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => setActivePanel(activePanel === "diagnostics" ? "editor" : "diagnostics")}
                  className={activePanel === "diagnostics" ? "shadow-sm ring-1 ring-ring/20" : ""}
                >
                  <FolderTree className="h-4 w-4 mr-2" />
                  <span className="hidden sm:inline">{t("settingsManager.diagnostics.button")}</span>
                </Button>
                <Button variant="ghost" size="sm" onClick={loadSettings}>
                  <RefreshCw className="h-4 w-4 mr-2" />
                  <span className="hidden sm:inline">{t("common.refresh")}</span>
                </Button>
              </div>
            </div>

            <SettingsScopeLine
              allSettings={allSettings}
              scope={activeScope}
              dirty={hasUnsavedChanges || (activePanel === "editor" && editorDirty)}
              readOnly={isReadOnly}
              loading={settingsLoading}
              error={!!error}
            />
          </>
        )}

        {/* Content */}
        {settingsLoading ? (
          <LoadingState
            isLoading={isLoading}
            error={error}
            loadingMessage={t("settingsManager.loading")}
            spinnerSize="lg"
          />
        ) : error ? (
          <LoadingState
            isLoading={false}
            error={error}
          />
        ) : settingsArea === "app" ? (
          <div className="flex flex-col gap-4 flex-none @2xl:flex-1 @2xl:min-h-0">
            {/* Appearance — app-level: theme + UI scale (OM-7, OM-4) */}
            <Card className="shrink-0" id="appearance-settings">
              <AppearanceSection
                isExpanded={isAppearanceExpanded}
                onToggle={(open) => setIsAppearanceExpanded(open)}
                readOnly={serverReadOnly}
              />
            </Card>

            {/* Providers — app-level: which agents/IDEs are browsed (OM-2) */}
            <Card className="shrink-0" id="providers-settings">
              <ProvidersSection
                isExpanded={isProvidersExpanded}
                onToggle={(open) => setIsProvidersExpanded(open)}
                readOnly={serverReadOnly}
              />
            </Card>

            {/* Session Resume Arguments — app-level, per provider (not Claude-only) */}
            <Card className="shrink-0" id="session-resume-settings">
              <SessionResumeSection
                isExpanded={isSessionResumeExpanded}
                onToggle={(open) => setIsSessionResumeExpanded(open)}
                readOnly={serverReadOnly}
              />
            </Card>

            {/* About — app-level: version, TeamBotics + upstream credits, license (OM-17) */}
            <Card className="shrink-0" id="about-settings">
              <AboutSection
                isExpanded={isAboutExpanded}
                onToggle={(open) => setIsAboutExpanded(open)}
              />
            </Card>
          </div>
        ) : (
          <div
            className="flex flex-col gap-4 flex-none @2xl:flex-1 @2xl:min-h-0"
            id="provider-settings-claude"
          >
            {/* The Claude Code provider page (OM-19): everything below is
                Claude's — its settings files, folders, exports and sources. */}
            <div className="shrink-0">
              <h2 className="text-title font-semibold">{t(CLAUDE_PROVIDER_SETTINGS_KEY)}</h2>
              <p className="text-list text-muted-foreground mt-1">
                {t("settings.claudePage.description")}
              </p>
            </div>

            {/* Custom Claude Directories — Claude-only scan sources */}
            <Card className="shrink-0" id="custom-directories-settings">
              <CustomDirectoriesSection
                isExpanded={isCustomDirsExpanded}
                onToggle={(open) => setIsCustomDirsExpanded(open)}
                readOnly={serverReadOnly}
              />
            </Card>

            {/* claude.ai account exports — Claude-only, read in place (#674) */}
            <Card className="shrink-0" id="claude-ai-exports-settings">
              <ClaudeAiExportsSection
                isExpanded={isClaudeAiExportsExpanded}
                onToggle={(open) => setIsClaudeAiExportsExpanded(open)}
                readOnly={serverReadOnly}
              />
            </Card>

            {/* WSL Settings — Claude's WSL scan sources, Windows Tauri only */}
            <Card className="shrink-0" id="wsl-settings">
              <WslSection
                isExpanded={isWslExpanded}
                onToggle={(open) => setIsWslExpanded(open)}
                readOnly={serverReadOnly}
              />
            </Card>

            {/* Claude Code settings editor */}
            {/* Sidebar and editor stack until the *container* is wide enough
                (≈672px), not the viewport — the pane sits beside the explorer
                and sessions column, so viewport breakpoints lied here. */}
            <div className="flex flex-col @2xl:flex-row gap-4 flex-none @2xl:flex-1 @2xl:min-h-0">
              {/* Left Sidebar */}
              <SettingsSidebar availableScopes={availableScopes} />

              {/* Main Content Area */}
              {activePanel === "editor" ? <SettingsEditorPane key={JSON.stringify([projectPath, activeScope])} onDirtyChange={setEditorDirty} /> : <SettingsDiagnosticsPanel />}
            </div>
          </div>
        )}
      </div>
    </SettingsManagerContext.Provider>
  );
};
