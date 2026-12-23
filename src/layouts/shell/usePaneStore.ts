/**
 * The split-view pane store (OM-43): a small standalone zustand store for
 * window-session layout state — which tabs have panes, which pane is
 * focused, and the divider widths.
 *
 * Deliberately NOT a `FullAppStore` slice (see `docs/split-view-note.md`):
 * panes are not tab state, they are never persisted (per window session
 * only), and no other store field depends on them. The pure operations
 * live in `src/navigation/panes.ts`; this store only holds the state.
 */
import { create } from "zustand";
import {
  EMPTY_PANES,
  closePane,
  focusPane,
  openInSplit,
  prunePanes,
  resizePane,
  toggleSplit,
  type PaneState,
} from "@/navigation/panes";

export interface PaneStore extends PaneState {
  openInSplit: (tabId: string, activeTabId: string) => void;
  toggleSplit: (stripOrder: readonly string[], activeTabId: string) => void;
  focusPane: (index: number) => void;
  closePane: (index: number) => void;
  resizePane: (dividerIndex: number, delta: number) => void;
  prunePanes: (existingTabIds: ReadonlySet<string>) => void;
  resetPanes: () => void;
}

export const usePaneStore = create<PaneStore>()((set) => ({
  ...EMPTY_PANES,
  openInSplit: (tabId, activeTabId) => set((s) => openInSplit(s, tabId, activeTabId)),
  toggleSplit: (stripOrder, activeTabId) => set((s) => toggleSplit(s, stripOrder, activeTabId)),
  focusPane: (index) => set((s) => focusPane(s, index)),
  closePane: (index) => set((s) => closePane(s, index)),
  resizePane: (dividerIndex, delta) => set((s) => resizePane(s, dividerIndex, delta)),
  prunePanes: (existingTabIds) => set((s) => prunePanes(s, existingTabIds)),
  resetPanes: () => set(EMPTY_PANES),
}));
