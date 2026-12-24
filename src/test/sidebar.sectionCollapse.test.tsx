/**
 * Collapsible sidebar sections (OM-56): the Library and Projects section
 * headers toggle their bodies on click, the state persists in the settings
 * slice (the store flag is what the persistence layer saves), the toggle is
 * a real button with aria-expanded, and collapsing Projects keeps the
 * section chrome (Providers button) on screen.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (
      key: string,
      options?: string | { defaultValue?: string; [name: string]: unknown }
    ) => {
      if (typeof options === "string") {
        return options;
      }
      return options?.defaultValue ?? key;
    },
  }),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/services/api", () => ({ api: vi.fn(async () => null) }));

vi.mock("@/hooks/useProviderDiscovery", () => ({
  useProviderDiscovery: () => ({ discover: vi.fn(), isDiscovering: false, hasSearched: false }),
}));

vi.mock("@/hooks/useSessionNameIndex", () => ({
  useSessionNameIndex: () => ({
    isIndexing: false,
    loadedCount: 0,
    totalCount: 0,
    sessionsByProject: new Map(),
  }),
}));

import { useAppStore } from "@/store/useAppStore";
import { LibrarySection } from "@/components/ProjectTree/components/LibrarySection";
import { ProjectTree } from "../components/ProjectTree";
import type { ClaudeProject } from "../types";

const pristine = useAppStore.getState();
beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAppStore.setState(pristine, true);
});

describe("Library section collapse (OM-56)", () => {
  const renderLibrary = () =>
    render(
      <LibrarySection
        activeItem={null}
        onGlobalStatsClick={() => {}}
        onOpenArchive={() => {}}
        onOpenSettingsManager={() => {}}
      />
    );

  it("toggles the library rows from the header, with aria-expanded tracking state", () => {
    renderLibrary();
    const toggle = screen.getByRole("button", { name: /project\.library\.title/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[data-library-item="recent"]')).not.toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[data-library-item="recent"]')).toBeNull();
    expect(useAppStore.getState().librarySectionCollapsed).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[data-library-item="recent"]')).not.toBeNull();
    expect(useAppStore.getState().librarySectionCollapsed).toBe(false);
  });

  it("renders collapsed when the persisted flag is set", () => {
    useAppStore.setState({ librarySectionCollapsed: true });
    renderLibrary();
    const toggle = screen.getByRole("button", { name: /project\.library\.title/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[data-library-item="recent"]')).toBeNull();
  });
});

describe("Projects section collapse (OM-56)", () => {
  const project: ClaudeProject = {
    name: "demo",
    path: "/tmp/demo",
    actual_path: "/tmp/demo",
    session_count: 2,
    message_count: 5,
    last_modified: "2026-02-21T00:00:00Z",
    provider: "claude",
  };

  const renderTree = () =>
    render(
      <ProjectTree
        projects={[project]}
        sessions={[]}
        selectedProject={null}
        selectedSession={null}
        onProjectSelect={vi.fn()}
        onSessionSelect={vi.fn()}
        onGlobalStatsClick={vi.fn()}
        isLoading={false}
      />
    );

  it("toggles the project list from the header and keeps the Providers button visible", () => {
    renderTree();
    const toggle = screen.getByRole("button", { name: /project\.projects/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // The search box lives in the collapsible body (the project itself sits
    // inside a collapsed "Temporary locations" group in this fixture).
    expect(screen.getByPlaceholderText("project.filterPlaceholder")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByPlaceholderText("project.filterPlaceholder")).toBeNull();
    expect(useAppStore.getState().projectsSectionCollapsed).toBe(true);
    // Section chrome stays: the Providers entry point (OM-20) is in the
    // header row, not the collapsible body.
    expect(screen.getByRole("button", { name: /settings\.providers\.title/ })).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByPlaceholderText("project.filterPlaceholder")).toBeInTheDocument();
  });

  it("renders collapsed when the persisted flag is set", () => {
    useAppStore.setState({ projectsSectionCollapsed: true });
    renderTree();
    const toggle = screen.getByRole("button", { name: /project\.projects/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByPlaceholderText("project.filterPlaceholder")).toBeNull();
  });
});
