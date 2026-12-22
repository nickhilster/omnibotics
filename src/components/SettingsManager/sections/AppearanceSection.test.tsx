import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceSection } from "./AppearanceSection";
// Real i18n so labels resolve like the app.
import "@/i18n";

const { storeState, themeState } = vi.hoisted(() => ({
  storeState: {
    uiScale: 100,
    setUiScale: vi.fn(async () => {}),
    density: "compact" as "compact" | "comfortable",
    setDensity: vi.fn(async () => {}),
  },
  themeState: {
    theme: "system" as "light" | "dark" | "system",
    setTheme: vi.fn(async () => {}),
    initializeTheme: vi.fn(async () => {}),
    isDarkMode: false,
  },
}));

vi.mock("@/store/useAppStore", () => ({
  useAppStore: Object.assign(
    (selector?: (s: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState,
    { getState: () => storeState },
  ),
}));

vi.mock("@/contexts/theme", () => ({
  useTheme: () => themeState,
}));

describe("AppearanceSection (OM-7, OM-4)", () => {
  beforeEach(() => {
    storeState.uiScale = 100;
    storeState.density = "compact";
    themeState.theme = "system";
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the theme choice with the current value selected", () => {
    render(<AppearanceSection isExpanded onToggle={() => {}} />);
    expect(screen.getByText("Appearance")).toBeTruthy();
    const system = screen.getByRole("radio", { name: "System" });
    expect(system.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Light" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Dark" })).toBeTruthy();
  });

  it("writes theme choices to the existing ThemeProvider state", () => {
    render(<AppearanceSection isExpanded onToggle={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(themeState.setTheme).toHaveBeenCalledWith("light");
  });

  it("offers the full UI scale range and persists the choice", () => {
    render(<AppearanceSection isExpanded onToggle={() => {}} />);
    for (const pct of [80, 90, 100, 110, 120, 130, 140, 150]) {
      expect(screen.getByRole("radio", { name: `${pct}%` })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("radio", { name: "130%" }));
    expect(storeState.setUiScale).toHaveBeenCalledWith(130);
  });

  it("marks the persisted UI scale as selected", () => {
    storeState.uiScale = 120;
    render(<AppearanceSection isExpanded onToggle={() => {}} />);
    expect(
      screen.getByRole("radio", { name: "120%" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("offers Compact and Comfortable density, Compact selected by default (OM-23)", () => {
    render(<AppearanceSection isExpanded onToggle={() => {}} />);
    expect(
      screen.getByRole("radio", { name: "Compact" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("radio", { name: "Comfortable" })).toBeTruthy();
  });

  it("persists the density choice and reflects the persisted value", () => {
    storeState.density = "comfortable";
    render(<AppearanceSection isExpanded onToggle={() => {}} />);
    expect(
      screen.getByRole("radio", { name: "Comfortable" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Compact" }));
    expect(storeState.setDensity).toHaveBeenCalledWith("compact");
  });
});
