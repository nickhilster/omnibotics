/**
 * Comfortable density reach (OM-41): every Library section row carries the
 * data-nav-row hook the density's scoped CSS grows (src/index.css), so the
 * whole sidebar — Library rows and expanded entries alike — takes the
 * comfortable treatment, not just the project tree below it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

vi.mock("@/services/api", () => ({ api: vi.fn(async () => null) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

import { useAppStore } from "@/store/useAppStore";
import { LibrarySection } from "@/components/ProjectTree/components/LibrarySection";

const pristine = useAppStore.getState();
beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAppStore.setState(pristine, true);
});

const renderLibrary = () =>
  render(
    <LibrarySection
      activeItem={null}
      onGlobalStatsClick={() => {}}
      onOpenArchive={() => {}}
      onOpenSettingsManager={() => {}}
    />,
  );

describe("Library section density hooks", () => {
  it("puts data-nav-row on every library row", () => {
    renderLibrary();
    for (const item of ["recent", "favorites", "globalStats", "archive", "settingsManager"]) {
      const row = document.querySelector(`[data-library-item="${item}"]`);
      expect(row, `library row ${item}`).not.toBeNull();
      expect(row!.hasAttribute("data-nav-row")).toBe(true);
    }
  });

  it("puts data-nav-row on the expanded empty-entry line", () => {
    renderLibrary();
    fireEvent.click(document.querySelector('[data-library-item="recent"]')!);
    const empty = document.querySelector("nav p[data-nav-row]");
    expect(empty).not.toBeNull();
  });

  it("puts data-nav-row on expanded entry rows", () => {
    useAppStore.setState({
      userMetadata: { ...pristine.userMetadata, sessions: { "s-1": { starred: true } } },
    });
    renderLibrary();
    fireEvent.click(document.querySelector('[data-library-item="favorites"]')!);
    const entry = document.querySelector("[data-library-entry]");
    expect(entry).not.toBeNull();
    expect(entry!.hasAttribute("data-nav-row")).toBe(true);
  });
});
