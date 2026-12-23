/**
 * The gear menu opens on the `app.preferences` command (Settings… ⌘, in the
 * app menu, and the palette) - plan §6: "그대로 + ⌘,".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SettingDropdown } from "./index";
import { OPEN_PREFERENCES_EVENT } from "@/commands/appEvents";
import { OPEN_SETTINGS_SECTION_EVENT } from "@/components/SettingsManager/settingsNavigation";
import { useAppStore } from "@/store/useAppStore";
import type { UseUpdaterReturn } from "@/hooks/useUpdater";

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/contexts/platform", () => ({ DesktopOnly: () => null }));
vi.mock("./ThemeMenuGroup", () => ({ ThemeMenuGroup: () => null }));
vi.mock("./LanguageMenuGroup", () => ({ LanguageMenuGroup: () => null }));
vi.mock("./FilterMenuGroup", () => ({ FilterMenuGroup: () => null }));
vi.mock("./ViewMenuGroup", () => ({ ViewMenuGroup: () => null }));
vi.mock("./FontMenuGroup", () => ({ FontMenuGroup: () => null }));
vi.mock("./AccessibilityMenuGroup", () => ({ AccessibilityMenuGroup: () => null }));

const updater = { state: { isChecking: false } } as unknown as UseUpdaterReturn;

describe("SettingDropdown", () => {
  afterEach(cleanup);

  it("opens on the preferences command", () => {
    render(<SettingDropdown updater={updater} />);
    expect(screen.queryByRole("menu")).toBeNull();
    act(() => {
      window.dispatchEvent(new Event(OPEN_PREFERENCES_EVENT));
    });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByText("settings.providers.title")).toBeTruthy();
  });

  // OM-39: changing the Claude folder is Claude-specific, so it left this
  // global menu for the Claude Code settings page.
  it("does not offer Change Folder", () => {
    render(<SettingDropdown updater={updater} />);
    act(() => {
      window.dispatchEvent(new Event(OPEN_PREFERENCES_EVENT));
    });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.queryByText("common.settings.changeFolder")).toBeNull();
  });

  // OM-40: Appearance leads the menu with Providers, and choosing it
  // deep-links into Settings with the Appearance section as the target
  // (the manager expands it on arrival) and switches the view to Settings.
  it("offers Appearance, deep-linking to the appearance section", async () => {
    const requested: string[] = [];
    const listener = (e: Event) => requested.push((e as CustomEvent<string>).detail);
    window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, listener);
    render(<SettingDropdown updater={updater} />);
    act(() => {
      window.dispatchEvent(new Event(OPEN_PREFERENCES_EVENT));
    });
    const label = screen.getByText("settings.appearance.title");
    const item = label.closest('[role="menuitem"]') ?? label;
    await act(async () => {
      item.click();
    });
    window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, listener);
    expect(requested).toEqual(["appearance"]);
    expect(useAppStore.getState().view).toBe("settingsManager");
  });

  it("stops listening once unmounted", () => {
    const { unmount } = render(<SettingDropdown updater={updater} />);
    unmount();
    act(() => {
      window.dispatchEvent(new Event(OPEN_PREFERENCES_EVENT));
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
