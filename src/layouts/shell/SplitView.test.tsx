/**
 * Split view rendering (OM-43): two panes show two different tabs — the
 * focused one live, the other as its snapshot — and the phone layout
 * (`singleView`) renders the live content alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MessageSquare, ChartColumn } from "lucide-react";
import i18n from "@/i18n";
import { SplitView, type SplitPaneInfo } from "./SplitView";

const panes: SplitPaneInfo[] = [
  {
    id: "a",
    icon: MessageSquare,
    label: "Alpha session",
    viewTitle: "Conversation",
    projectName: "alpha-project",
    sessionTitle: "Alpha session",
    historyDepth: 2,
    unavailable: false,
  },
  {
    id: "b",
    icon: ChartColumn,
    label: "beta-project · Analytics",
    viewTitle: "Analytics",
    projectName: "beta-project",
    sessionTitle: null,
    historyDepth: 0,
    unavailable: false,
  },
];

const props = () => ({
  panes,
  activePaneId: "a",
  widths: [0.5, 0.5],
  liveContent: <div>live alpha content</div>,
  onFocusPane: vi.fn(),
  onClosePane: vi.fn(),
  onResizePane: vi.fn(),
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("SplitView", () => {
  it("renders two panes with two different tabs' content", () => {
    const p = props();
    render(<SplitView {...p} />);
    // The focused pane renders the live screen.
    expect(screen.getByText("live alpha content")).not.toBeNull();
    // The other pane renders its own tab's snapshot, not the live screen.
    expect(screen.getByText("beta-project · Analytics")).not.toBeNull();
    expect(screen.getByText("Analytics")).not.toBeNull();
    expect(screen.getByText("beta-project")).not.toBeNull();
    expect(screen.getAllByText("live alpha content")).toHaveLength(1);
    // One divider between two panes.
    expect(document.querySelectorAll("[data-split-divider]")).toHaveLength(1);
    expect(document.querySelector('[data-pane="a"]')?.getAttribute("data-pane-live")).toBe("true");
    expect(document.querySelector('[data-pane="b"]')?.getAttribute("data-pane-live")).toBeNull();
  });

  it("selecting a snapshot pane focuses it; closing a pane reports its tab", () => {
    const p = props();
    render(<SplitView {...p} />);
    fireEvent.click(screen.getByText("Show live"));
    expect(p.onFocusPane).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getByRole("button", { name: "Close pane beta-project · Analytics" }));
    expect(p.onClosePane).toHaveBeenCalledWith("b");
  });

  it("phone width (singleView) renders the single live view only", () => {
    const p = props();
    render(<SplitView {...p} singleView />);
    expect(screen.getByText("live alpha content")).not.toBeNull();
    expect(screen.queryByText("beta-project · Analytics")).toBeNull();
    expect(document.querySelector("[data-split-view]")).toBeNull();
  });

  it("fewer than two panes renders the single live view", () => {
    const p = props();
    render(<SplitView {...p} panes={[panes[0]!]} widths={[1]} />);
    expect(screen.getByText("live alpha content")).not.toBeNull();
    expect(document.querySelector("[data-split-view]")).toBeNull();
  });
});
