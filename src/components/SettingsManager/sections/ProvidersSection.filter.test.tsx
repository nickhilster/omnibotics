import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProvidersSection } from "./ProvidersSection";
import { visibleProviderRows } from "./providersFilterUtils";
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

describe("visibleProviderRows (OM-42)", () => {
  const rows = [
    { id: "claude", status: "detected" as const },
    { id: "codex", status: "no-sessions" as const },
    { id: "zed", status: "not-detected" as const },
    { id: "aider", status: "not-detected" as const },
  ];

  it("shows every row when the filter is off", () => {
    expect(visibleProviderRows(rows, false).map((r) => r.id)).toEqual([
      "claude",
      "codex",
      "zed",
      "aider",
    ]);
  });

  it("hides only the not-detected rows when the filter is on, order preserved", () => {
    expect(visibleProviderRows(rows, true).map((r) => r.id)).toEqual([
      "claude",
      "codex",
    ]);
  });

  it("is empty when nothing was detected and the filter is on", () => {
    expect(
      visibleProviderRows([{ id: "zed", status: "not-detected" as const }], true)
    ).toEqual([]);
  });
});

describe("ProvidersSection Only detected filter (OM-42)", () => {
  beforeEach(() => {
    state.providers = [detectedClaude, sessionlessCodex];
    state.hasDetectedProviders = true;
    state.isDetectingProviders = false;
    state.detectProviders = vi.fn(async () => true);
    state.providersOnlyDetected = false;
    state.userMetadata.settings.disabledProviderIds = [];
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults off: the full list shows, including not-detected providers", () => {
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(screen.getByText("Zed")).toBeTruthy();
    expect(screen.getAllByText("Not detected").length).toBeGreaterThan(0);
    const filter = screen.getByRole("switch", { name: "Only detected" });
    expect(filter.getAttribute("aria-checked")).toBe("false");
  });

  it("when on, hides not-detected rows but keeps detected and no-sessions rows", () => {
    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);

    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Detected")).toBeTruthy();
    expect(screen.getByText("Codex CLI")).toBeTruthy();
    expect(screen.getByText("Found, no sessions yet")).toBeTruthy();
    expect(screen.queryByText("Zed")).toBeNull();
    expect(screen.queryByText("Not detected")).toBeNull();
  });

  it("keeps the summary line truthful in both views", () => {
    const { unmount } = render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(screen.getByText(/1 of \d+ providers detected/)).toBeTruthy();
    unmount();

    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(screen.getByText(/1 of \d+ providers detected/)).toBeTruthy();
  });

  it("reports switch changes through the persisted setting", () => {
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    fireEvent.click(screen.getByRole("switch", { name: "Only detected" }));
    expect(state.setProvidersOnlyDetected).toHaveBeenCalledWith(true);
  });

  it("shows an empty note when the filter hides every row", () => {
    state.providers = [];
    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(
      screen.getByText("No providers detected on this machine yet.")
    ).toBeTruthy();
  });

  it("does not claim an empty result before detection has run", () => {
    // hasDetectedProviders is only set by a successful scan; before that the
    // summary says "Detection has not run yet" and the empty-result note
    // must not contradict it (Sol review, OM-42 fix).
    state.providers = [];
    state.hasDetectedProviders = false;
    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(
      screen.queryByText("No providers detected on this machine yet.")
    ).toBeNull();
    expect(
      screen.getByText("Detection has not run yet on this machine.")
    ).toBeTruthy();
  });

  it("does not claim an empty result while detection is in flight", () => {
    state.providers = [];
    state.hasDetectedProviders = false;
    state.isDetectingProviders = true;
    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(
      screen.queryByText("No providers detected on this machine yet.")
    ).toBeNull();
  });

  it("does not claim an empty result after a failed detection", () => {
    // A failed scan leaves hasDetectedProviders false (the slice keeps the
    // last known state), so the empty-result note stays hidden.
    state.providers = [];
    state.hasDetectedProviders = false;
    state.detectProviders = vi.fn(async () => false);
    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    expect(
      screen.queryByText("No providers detected on this machine yet.")
    ).toBeNull();
    expect(
      screen.getByText("Detection has not run yet on this machine.")
    ).toBeTruthy();
  });

  it("keeps the last-enabled guard in the filtered view, and hidden rows offer no switch", () => {
    // Claude is the only detected provider and it is enabled: its switch is
    // inert (OM-2 guard) whether or not the list is filtered.
    state.providersOnlyDetected = true;
    state.userMetadata.settings.disabledProviderIds = ["trae"];
    render(<ProvidersSection isExpanded onToggle={() => {}} />);

    const claudeSwitch = screen.getByRole("switch", {
      name: "Include Claude Code in browsing",
    });
    expect(claudeSwitch.hasAttribute("disabled")).toBe(true);

    // Trae is disabled and not detected: hidden by the filter, so the
    // filtered view cannot change its state.
    expect(
      screen.queryByRole("switch", { name: "Include Trae in browsing" })
    ).toBeNull();
    expect(state.setProviderEnabled).not.toHaveBeenCalled();
  });

  it("still toggles a visible provider from the filtered view", () => {
    state.providersOnlyDetected = true;
    render(<ProvidersSection isExpanded onToggle={() => {}} />);
    const codexSwitch = screen.getByRole("switch", {
      name: "Include Codex CLI in browsing",
    });
    fireEvent.click(codexSwitch);
    expect(state.setProviderEnabled).toHaveBeenCalledWith("codex", false);
  });
});
