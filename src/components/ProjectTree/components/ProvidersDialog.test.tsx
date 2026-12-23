import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProvidersDialog } from "./ProvidersDialog";
import type { ProviderInfo } from "@/types";
// Real i18n so labels resolve like the app.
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

vi.mock("@/hooks/analytics/useAnalyticsNavigation", () => ({
  useAnalyticsNavigation: () => ({ switchToSettings: vi.fn() }),
}));

const detectedClaude: ProviderInfo = {
  id: "claude",
  display_name: "Claude Code",
  base_path: "/home/user/.claude",
  is_available: true,
};

describe("ProvidersDialog (OM-20)", () => {
  beforeEach(() => {
    state.providers = [detectedClaude];
    state.hasDetectedProviders = true;
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("opens the full Providers surface from the main browsing UI", () => {
    render(<ProvidersDialog open onOpenChange={() => {}} />);

    expect(screen.getByRole("dialog")).toBeTruthy();
    // The whole supported list is here, not just detected providers.
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Zed")).toBeTruthy();
    expect(
      screen.getByText("Choose which providers to scan and browse")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Re-scan/ })).toBeTruthy();
  });

  it("renders nothing while closed", () => {
    render(<ProvidersDialog open={false} onOpenChange={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
