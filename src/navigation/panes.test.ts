/**
 * Pane state logic (OM-43): the cap, focus return on close, per-pane tab
 * independence and divider widths — all pure, per `docs/split-view-note.md`.
 */
import { describe, expect, it } from "vitest";
import {
  EMPTY_PANES,
  MAX_PANES,
  MIN_PANE_FRACTION,
  canOpenInSplit,
  closePane,
  focusPane,
  isSplitVisible,
  openInSplit,
  prunePanes,
  resizePane,
  toggleSplit,
  type PaneState,
} from "./panes";

const state = (tabIds: string[], focusedIndex = 0): PaneState => ({
  tabIds,
  focusedIndex,
  widths: tabIds.map(() => 1 / tabIds.length),
});

describe("openInSplit", () => {
  it("starts from the active tab and adds the new pane to its right", () => {
    const next = openInSplit(EMPTY_PANES, "b", "a");
    expect(next.tabIds).toEqual(["a", "b"]);
    // Focus does not move: the user keeps working in the live pane.
    expect(next.focusedIndex).toBe(0);
    expect(isSplitVisible(next)).toBe(true);
  });

  it("inserts right of the focused pane, not at the end", () => {
    const next = openInSplit(state(["a", "b"], 0), "c", "a");
    expect(next.tabIds).toEqual(["a", "c", "b"]);
  });

  it("stops at the cap and says so through canOpenInSplit", () => {
    const full = state(["a", "b", "c"]);
    expect(full.tabIds).toHaveLength(MAX_PANES);
    expect(canOpenInSplit(full, "d")).toBe(false);
    expect(openInSplit(full, "d", "a")).toEqual(full);
  });

  it("focuses the existing pane instead of duplicating a tab", () => {
    const next = openInSplit(state(["a", "b"], 0), "b", "a");
    expect(next.tabIds).toEqual(["a", "b"]);
    expect(next.focusedIndex).toBe(1);
    expect(canOpenInSplit(state(["a", "b", "c"]), "b")).toBe(true);
  });

  it("opening the active tab itself in split is a no-op from empty", () => {
    expect(openInSplit(EMPTY_PANES, "a", "a")).toEqual({ tabIds: ["a"], focusedIndex: 0, widths: [1] });
  });
});

describe("toggleSplit", () => {
  it("turns on with the active tab and the next strip tab", () => {
    const next = toggleSplit(EMPTY_PANES, ["a", "b", "c"], "b");
    expect(next.tabIds).toEqual(["b", "a"]);
    expect(next.focusedIndex).toBe(0);
  });

  it("turns on with a lone pane when there is only one tab", () => {
    expect(toggleSplit(EMPTY_PANES, ["a"], "a").tabIds).toEqual(["a"]);
    expect(isSplitVisible(toggleSplit(EMPTY_PANES, ["a"], "a"))).toBe(false);
  });

  it("turns off by discarding the panes", () => {
    expect(toggleSplit(state(["a", "b"]), ["a", "b"], "a")).toEqual(EMPTY_PANES);
  });
});

describe("closePane and focus return", () => {
  it("closing the focused pane focuses its right neighbour", () => {
    const next = closePane(state(["a", "b", "c"], 1), 1);
    expect(next.tabIds).toEqual(["a", "c"]);
    expect(next.tabIds[next.focusedIndex]).toBe("c");
  });

  it("closing the last pane focuses its left neighbour", () => {
    const next = closePane(state(["a", "b", "c"], 2), 2);
    expect(next.tabIds[next.focusedIndex]).toBe("b");
  });

  it("closing a pane left of focus shifts focus with its tab", () => {
    const next = closePane(state(["a", "b", "c"], 2), 0);
    expect(next.tabIds[next.focusedIndex]).toBe("c");
  });

  it("closing down to one pane exits split mode", () => {
    expect(closePane(state(["a", "b"], 0), 0)).toEqual(EMPTY_PANES);
    expect(closePane(state(["a", "b"], 1), 1)).toEqual(EMPTY_PANES);
  });

  it("ignores an out-of-range index", () => {
    const s = state(["a", "b"]);
    expect(closePane(s, 5)).toBe(s);
  });
});

describe("per-pane active tab independence", () => {
  it("focusing one pane never changes another pane's tab", () => {
    const s = state(["a", "b", "c"], 0);
    const next = focusPane(s, 2);
    expect(next.tabIds).toEqual(["a", "b", "c"]);
    expect(next.focusedIndex).toBe(2);
    expect(focusPane(next, 1).tabIds).toEqual(["a", "b", "c"]);
  });

  it("focusPane clamps", () => {
    expect(focusPane(state(["a", "b"]), 9).focusedIndex).toBe(1);
    expect(focusPane(state(["a", "b"]), -3).focusedIndex).toBe(0);
  });
});

describe("divider widths", () => {
  it("widths always sum to 1 and respect the minimum", () => {
    const s = state(["a", "b", "c"]);
    const wide = resizePane(s, 0, 0.9);
    expect(wide.widths.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(Math.min(...wide.widths)).toBeGreaterThanOrEqual(MIN_PANE_FRACTION - 1e-9);
    // The untouched pair keeps its relative share: pane 3 only loses to the pair's floor.
    expect(wide.widths[0]).toBeGreaterThan(wide.widths[1]!);
  });

  it("a drag moves only the two panes beside the divider", () => {
    const s: PaneState = { tabIds: ["a", "b", "c"], focusedIndex: 0, widths: [0.4, 0.3, 0.3] };
    const next = resizePane(s, 1, 0.1);
    expect(next.widths[0]).toBeCloseTo(0.4);
    expect(next.widths[1]).toBeCloseTo(0.4);
    expect(next.widths[2]).toBeCloseTo(0.2);
  });

  it("ignores invalid dividers and deltas", () => {
    const s = state(["a", "b"]);
    expect(resizePane(s, 1, 0.1)).toBe(s);
    expect(resizePane(s, 0, Number.NaN)).toBe(s);
  });
});

describe("prunePanes", () => {
  it("drops panes whose tab closed and keeps focus on its tab", () => {
    const next = prunePanes(state(["a", "b", "c"], 2), new Set(["a", "c"]));
    expect(next.tabIds).toEqual(["a", "c"]);
    expect(next.tabIds[next.focusedIndex]).toBe("c");
  });

  it("returns the same state when nothing was pruned", () => {
    const s = state(["a", "b"]);
    expect(prunePanes(s, new Set(["a", "b", "c"]))).toBe(s);
  });

  it("empties when every pane's tab is gone", () => {
    expect(prunePanes(state(["a", "b"]), new Set(["z"]))).toEqual(EMPTY_PANES);
  });
});
