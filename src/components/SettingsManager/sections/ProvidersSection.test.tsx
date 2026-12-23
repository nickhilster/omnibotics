import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProvidersSection } from "./ProvidersSection";
import type { ProviderInfo } from "@/types";
// Real i18n so labels and interpolated strings resolve like the app.
import "@/i18n";

const { state } = vi.hoisted(() => {
  const state = {
    providers: [] as ProviderInfo[],
    hasDetectedProviders: true,
    isDetectingProviders: false,
    isLoadingProjects: false,
    detectProviders: vi.fn(async () => true),
    discoverProviders: vi.fn(async () => {}),
    setProviderEnabled: vi.fn(async () => {}),
    providersOnlyDetected: false,
    setProvidersOnlyDetected: vi.fn(async () => {}),
    userMetadata: {
      settings: { disabledProviderIds: [] as string[] },
    },
  };
  return { state };
});

vi.mock("@/store/useAppStore", () => ({
  useAppStore: Object.assign(
    (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
    { getState: () => state }
  ),
}));

const { nav } = vi.hoisted(() => ({
  nav: { switchToSettings: vi.fn(), openSettingsSection: vi.fn() },
}));
vi.mock("@/hooks/analytics/useAnalyticsNavigation", () => ({
  useAnalyticsNavigation: () => ({ switchToSettings: nav.switchToSettings }),
}));
vi.mock("../settingsNavigation", () => ({
  openSettingsSection: (sectionId: string) => nav.openSettingsSection(sectionId),
}));

const detectedClaude: ProviderInfo = {
  id: "claude",
  display_name: "Claude Code",
  base_path: "/home/user/.claude",
  is_available: true,
};

const sessionlessCodex: ProviderInfo = {
  id: "codex",
  display_name: "Codex CLI",
  base_path: "/home/user/.codex",
  is_available: false,
};

describe("ProvidersSection (OM-2)", () => {
  beforeEach(() => {
    state.providers = [detectedClaude, sessionlessCodex];
    state.hasDetectedProviders = true;
    state.userMetadata.settings.disabledProviderIds = [];
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("lists every supported provider with its detection status and path", () => {
    render(<ProvidersSection isExpanded onToggle={() => {}} />);

    // Detected: named, badged, and showing where its data lives.
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Detected")).toBeTruthy();
    expect(screen.getByText("/home/user/.claude")).toBeTruthy();

    // Present on disk but no session store yet is its own status.
    expect(screen.getByText("Codex CLI")).toBeTruthy();
    expect(screen.getByText("Found, no sessions yet")).toBeTruthy();
    expect(screen.getByText("/home/user/.codex")).toBeTruthy();

    // Absent from the detection result entirely: not detected.
    expect(screen.getByText("Zed")).toBeTruthy();
    expect(screen.getAllByText("Not detected").length).toBeGreaterThan(0);

    expect(screen.getByText(/1 of \d+ providers detected/)).toBeTruthy();
  });

  it("reflects disabled providers and reports switch changes", () => {
    state.userMetadata.settings.disabledProviderIds = ["trae"];
    render(<ProvidersSection isExpanded onToggle={() => {}} />);

    const traeSwitch = screen.getByRole("switch", {
      name: "Include Trae in browsing",
    });
    expect(traeSwitch.getAttribute("aria-checked")).toBe("false");

    const codexSwitch = screen.getByRole("switch", {
      name: "Include Codex CLI in browsing",
    });
    expect(codexSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(codexSwitch);
    expect(state.setProviderEnabled).toHaveBeenCalledWith("codex", false);
  });

  it("re-runs discovery from the Re-scan button", () => {
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Re-scan/ }));
    expect(state.discoverProviders).toHaveBeenCalledTimes(1);
  });

  it("runs a plain detection on first open when nothing was detected yet", () => {
    state.providers = [];
    state.hasDetectedProviders = false;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(state.detectProviders).toHaveBeenCalledTimes(1);
  });

  it("labels the scan action Scan before the first run, Re-scan after (OM-20)", () => {
    state.providers = [];
    state.hasDetectedProviders = false;
    const { unmount } = render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(screen.getByRole("button", { name: /^Scan$/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Re-scan/ })).toBeNull();
    unmount();

    state.providers = [detectedClaude, sessionlessCodex];
    state.hasDetectedProviders = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(screen.getByRole("button", { name: /Re-scan/ })).toBeTruthy();
  });

  it("groups the toggles under a plain choose heading (OM-20)", () => {
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(
      screen.getByText("Choose which providers to scan and browse")
    ).toBeTruthy();
  });

  it("offers a Settings affordance only on the Claude row, deep-linking to its provider page (OM-19)", () => {
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    const configure = screen.getByRole("button", {
      name: "Open Claude Code settings",
    });
    expect(screen.queryByRole("button", { name: "Open Codex CLI settings" })).toBeNull();
    fireEvent.click(configure);
    expect(nav.openSettingsSection).toHaveBeenCalledWith("claude-code");
    expect(nav.switchToSettings).toHaveBeenCalledTimes(1);
  });
});
