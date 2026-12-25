/**
 * Deep links into Settings expand their section on arrival (OM-40).
 *
 * `openSettingsSection` is the one deep-link mechanism (gear menu, session
 * menus, the Providers surface). Whichever section it names — an app-area
 * card or one of the Claude page's own cards — the manager lands on the
 * right area with that card expanded; a request made before the manager
 * mounts is honoured on mount. The sections are probes here: they render
 * the expansion state the manager hands them, which is the wiring under
 * test (each section's own rendering has its own suite).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnifiedSettingsManager } from "./UnifiedSettingsManager";
import {
  consumeRequestedSettingsSection,
  openSettingsSection,
} from "./settingsNavigation";
import { useAppStore } from "@/store/useAppStore";
import type { AllSettingsResponse } from "@/types";

const { apiMock, probe, openModal } = vi.hoisted(() => {
  /** A section stand-in that renders the expansion state it is handed. */
  const probe = async (testId: string) => {
    const { createElement } = await import("react");
    return (props: { isExpanded: boolean }) =>
      createElement("div", {
        "data-testid": testId,
        "data-expanded": String(props.isExpanded),
      });
  };
  return { apiMock: vi.fn(), probe, openModal: vi.fn() };
});
vi.mock("@/services/api", () => ({ api: apiMock }));
vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/useMCPServers", () => ({
  useMCPServers: () => ({
    userClaudeJson: {},
    localClaudeJson: {},
    userSettings: {},
    userMcpFile: {},
    projectMcpFile: {},
    saveMCPServers: vi.fn(),
  }),
}));
// The manager's Claude page carries the Change Folder button (OM-39).
vi.mock("@/contexts/modal", () => ({ useModal: () => ({ openModal }) }));
vi.mock("./sidebar/SettingsSidebar", () => ({ SettingsSidebar: () => null }));
vi.mock("./SettingsScopeLine", () => ({ SettingsScopeLine: () => null }));
vi.mock("./editor/SettingsEditorPane", () => ({ SettingsEditorPane: () => null }));
vi.mock("./dialogs/SettingsDiagnosticsPanel", () => ({
  SettingsDiagnosticsPanel: () => null,
}));

vi.mock("./sections/AppearanceSection", async () => ({
  AppearanceSection: await probe("appearance-section"),
}));
vi.mock("./sections/ProvidersSection", async () => ({
  ProvidersSection: await probe("providers-section"),
}));
vi.mock("./sections/SessionResumeSection", async () => ({
  SessionResumeSection: await probe("session-resume-section"),
}));
vi.mock("./sections/CustomDirectoriesSection", async () => ({
  CustomDirectoriesSection: await probe("custom-directories-section"),
}));
vi.mock("./sections/ClaudeAiExportsSection", async () => ({
  ClaudeAiExportsSection: await probe("claude-ai-exports-section"),
}));
vi.mock("./sections/WslSection", async () => ({
  WslSection: await probe("wsl-section"),
}));

const fixture = (): AllSettingsResponse => ({
  user: "{}",
  project: "{}",
  local: "{}",
  managed: null,
  metadata: {
    serverHome: "/home",
    scopes: {
      user: { path: "/home/.claude/settings.json", state: "present", readOnly: false },
      project: { path: "/p/.claude/settings.json", state: "missing", readOnly: false },
      local: { path: "/p/.claude/settings.local.json", state: "missing", readOnly: false },
      managed: { path: null, state: "unsupported", readOnly: true },
    },
  },
});

const expanded = (testId: string) =>
  screen.getByTestId(testId).getAttribute("data-expanded");

async function openManager() {
  const utils = render(<UnifiedSettingsManager projectPath="/p" />);
  // Let the settings load land so the sections render.
  await act(async () => {});
  return utils;
}

beforeEach(() => {
  // Settings schedules a delayed scroll after navigation. Keep it inside
  // this test's DOM lifetime.
  vi.useFakeTimers();
  apiMock.mockReset();
  openModal.mockClear();
  apiMock.mockResolvedValue(fixture());
  consumeRequestedSettingsSection();
  useAppStore.setState({ settingsArea: "app" });
  // jsdom has no scrollIntoView; the manager scrolls the target card in.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("openSettingsSection expands its target on arrival (OM-40)", () => {
  it("expands Appearance when the deep link arrives after mount", async () => {
    await openManager();
    expect(expanded("appearance-section")).toBe("false");
    act(() => {
      openSettingsSection("appearance");
    });
    expect(expanded("appearance-section")).toBe("true");
    expect(useAppStore.getState().settingsArea).toBe("app");
  });

  it("honours a request made before the manager mounts", async () => {
    openSettingsSection("providers");
    await openManager();
    expect(expanded("providers-section")).toBe("true");
  });

  it.each([
    ["session-resume", "session-resume-section"],
    ["providers", "providers-section"],
  ])("expands the app-area section %s", async (sectionId, testId) => {
    await openManager();
    act(() => {
      openSettingsSection(sectionId);
    });
    expect(expanded(testId)).toBe("true");
    expect(useAppStore.getState().settingsArea).toBe("app");
  });

  it.each([
    ["custom-directories", "custom-directories-section"],
    ["claude-ai-exports", "claude-ai-exports-section"],
    ["wsl", "wsl-section"],
  ])(
    "lands on the Claude area with %s expanded",
    async (sectionId, testId) => {
      await openManager();
      act(() => {
        openSettingsSection(sectionId);
      });
      expect(useAppStore.getState().settingsArea).toBe("claude");
      expect(expanded(testId)).toBe("true");
    }
  );

  it("OM-39: Change Folder exists only in Claude settings and opens the picker", async () => {
    await openManager();
    expect(screen.queryByRole("button", { name: "common.settings.changeFolder" })).toBeNull();
    act(() => { openSettingsSection("claude-code"); });
    const changeFolder = screen.getByRole("button", { name: "common.settings.changeFolder" });
    fireEvent.click(changeFolder);
    expect(openModal).toHaveBeenCalledWith("folderSelector", { mode: "change" });
    expect(openModal).toHaveBeenCalledTimes(1);
  });

  it("switches to the Claude area without expanding a card for claude-code", async () => {
    await openManager();
    act(() => {
      openSettingsSection("claude-code");
    });
    expect(useAppStore.getState().settingsArea).toBe("claude");
    expect(expanded("custom-directories-section")).toBe("false");
    expect(expanded("claude-ai-exports-section")).toBe("false");
    expect(expanded("wsl-section")).toBe("false");
  });
});
