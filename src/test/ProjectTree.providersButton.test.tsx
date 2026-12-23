/**
 * Providers button tooltip (OM-46): neither Providers button instance may
 * carry a native title tooltip — on the expanded sidebar button it rendered
 * on top of the OM-24 legend HoverCard (double tooltip). The legend card
 * stays the only hover surface; the collapsed-rail button keeps its
 * aria-label as its accessible name.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ProjectTree } from "../components/ProjectTree";
import type { ClaudeProject } from "../types";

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

const project: ClaudeProject = {
  name: "demo",
  path: "/tmp/demo",
  actual_path: "/tmp/demo",
  session_count: 2,
  message_count: 5,
  last_modified: "2026-02-21T00:00:00Z",
  provider: "claude",
};

function makeProps(overrides: Partial<React.ComponentProps<typeof ProjectTree>> = {}) {
  return {
    projects: [project],
    sessions: [],
    selectedProject: null,
    selectedSession: null,
    onProjectSelect: vi.fn(),
    onSessionSelect: vi.fn(),
    onGlobalStatsClick: vi.fn(),
    isLoading: false,
    ...overrides,
  };
}

describe("Providers button legacy tooltip (OM-46)", () => {
  it("expanded sidebar: the Providers button has no title tooltip and the legend still renders on hover", async () => {
    render(<ProjectTree {...makeProps()} />);

    const button = screen.getByRole("button", { name: /settings\.providers\.title/ });
    expect(button.getAttribute("title")).toBeNull();

    // The OM-24 legend is untouched: hovering the trigger opens the card
    // (250 ms open delay) with the provider rows and counts.
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.pointerEnter(button);
    fireEvent.mouseEnter(button);
    fireEvent.focus(button);
    await waitFor(
      () => {
        expect(document.querySelector("[data-provider-legend]")).not.toBeNull();
      },
      { timeout: 3000 }
    );
    expect(screen.getByText("Provider legend")).toBeTruthy();

    // OM-47: the opened card carries the opaque popover surface classes.
    const card = document.querySelector("[data-provider-legend]")!.parentElement!;
    expect(card.className).toContain("bg-popover");
    expect(card.className).toContain("border-border");
    expect(card.className).toContain("shadow-popover");
    // tailwind-merge: the explicit popover shadow replaces the shared
    // HoverCard default shadow-md rather than stacking with it.
    expect(card.className).not.toContain("shadow-md");
    expect(card.className).not.toMatch(/bg-popover\//);

    // OM-49: the card is portalled out of the sidebar subtree. Staying
    // inside the <aside> put it in the sidebar's stacking/paint context,
    // where the workspace pane painted over its right edge.
    expect(card.closest("aside")).toBeNull();
    expect(document.body.contains(card)).toBe(true);
  });

  it("collapsed rail: the Providers icon button has no title tooltip but keeps its aria-label", () => {
    render(
      <ProjectTree
        {...makeProps({
          isCollapsed: true,
          onToggleCollapse: vi.fn(),
          onOpenArchive: vi.fn(),
          onOpenSettingsManager: vi.fn(),
        })}
      />
    );

    const button = screen.getByRole("button", { name: "settings.providers.title" });
    expect(button.getAttribute("title")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("settings.providers.title");

    // Other rail buttons keep their native tooltip — only Providers lost it.
    const expand = screen.getByRole("button", { name: "Expand sidebar" });
    expect(expand.getAttribute("title")).toBe("Expand sidebar");
  });
});
