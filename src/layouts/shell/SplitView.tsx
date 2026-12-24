/**
 * Split view (OM-43; `docs/split-view-note.md`): up to three panes side by
 * side inside the shell's view panel.
 *
 * There is one live store and the active tab IS it, so only the focused
 * pane — the one whose tab is active — renders the live screen (the exact
 * node the shell renders in single view, passed in as `liveContent`).
 * Every other pane renders its tab's snapshot: the registry icon and
 * screen name for its saved place, its tab label, project and session.
 * Selecting a snapshot pane activates its tab through the normal tab
 * pipeline, which makes that pane the live one.
 *
 * Density (OM-23) and UI scale need no code here: the panes render inside
 * the app root, under the root `density-comfortable` class and the webview
 * zoom, and use the same token classes as the tab strip.
 *
 * `singleView` (the phone layout, below the `md` breakpoint) renders the
 * live content alone, exactly as the shell does today.
 */
import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SplitPaneInfo {
  /** The tab id this pane shows. */
  id: string;
  icon: LucideIcon;
  /** The tab's label, as the tab strip shows it. */
  label: string;
  /** The saved place's screen name (the registry title, translated). */
  viewTitle: string;
  projectName: string | null;
  sessionTitle: string | null;
  /** Saved back-history depth of the tab's place history. */
  historyDepth: number;
  unavailable: boolean;
}

export interface SplitViewProps {
  panes: SplitPaneInfo[];
  /** The tab id of the live (focused) pane: the store's active tab. */
  activePaneId: string | null;
  /** Pane width fractions, same length as `panes`. */
  widths: number[];
  /** The live screen, rendered inside the focused pane. */
  liveContent: ReactNode;
  /** Phone / narrow layout: render `liveContent` alone. */
  singleView?: boolean;
  onFocusPane: (id: string) => void;
  onClosePane: (id: string) => void;
  /** Move divider `dividerIndex` by a fraction of the row. */
  onResizePane: (dividerIndex: number, delta: number) => void;
}

export function SplitView({
  panes,
  activePaneId,
  widths,
  liveContent,
  singleView = false,
  onFocusPane,
  onClosePane,
  onResizePane,
}: SplitViewProps) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ divider: number; lastX: number } | null>(null);

  if (singleView || panes.length < 2) return <>{liveContent}</>;

  const onDividerPointerDown = (divider: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    dragRef.current = { divider, lastX: event.clientX };
  };
  const onDividerPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const rowWidth = rowRef.current?.clientWidth ?? 0;
    if (!drag || rowWidth <= 0) return;
    const delta = (event.clientX - drag.lastX) / rowWidth;
    drag.lastX = event.clientX;
    if (delta !== 0) onResizePane(drag.divider, delta);
  };
  const endDrag = () => {
    dragRef.current = null;
  };

  return (
    <div ref={rowRef} data-split-view="" className="flex h-full min-h-0 w-full">
      {panes.map((pane, index) => {
        const live = pane.id === activePaneId;
        const Icon = pane.icon;
        // format-guard: not-a-share — layout width, not a share
        const widthPercent = `${(widths[index] ?? 1 / panes.length) * 100}%`;
        return (
          <div key={pane.id} className="flex min-w-0" style={{ width: widthPercent }}>
            <section
              data-pane={pane.id}
              data-pane-live={live ? "true" : undefined}
              aria-label={pane.label}
              className={cn(
                "flex min-w-0 flex-1 flex-col overflow-hidden",
                !live && "cursor-pointer bg-muted/30 hover:bg-muted/50",
              )}
              onClick={live ? undefined : () => onFocusPane(pane.id)}
            >
              <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border/50 px-2">
                <Icon className={cn("h-3.5 w-3.5 shrink-0", live ? "text-accent" : "text-muted-foreground")} />
                <span className="min-w-0 flex-1 truncate text-list">{pane.label}</span>
                <button
                  type="button"
                  aria-label={t("common.split.closePaneNamed", { name: pane.label })}
                  title={t("common.split.closePane")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClosePane(pane.id);
                  }}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {live ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{liveContent}</div>
              ) : (
                <div className="flex flex-1 flex-col items-start gap-1 overflow-hidden p-3">
                  <p className="text-body font-medium text-foreground">{pane.viewTitle}</p>
                  {pane.projectName && <p className="max-w-full truncate text-list text-muted-foreground">{pane.projectName}</p>}
                  {pane.sessionTitle && pane.sessionTitle !== pane.label && (
                    <p className="max-w-full truncate text-list text-muted-foreground">{pane.sessionTitle}</p>
                  )}
                  <p className="mt-2 text-list text-muted-foreground">
                    {pane.unavailable ? t("common.tabs.unavailableTitle") : t("common.split.snapshot")}
                  </p>
                  <p className="text-list text-muted-foreground">
                    {t("common.split.historyDepth", { count: pane.historyDepth })}
                  </p>
                  <span className="mt-3 inline-flex rounded-md border border-border px-2 py-1 text-list text-foreground">
                    {t("common.split.showLive")}
                  </span>
                </div>
              )}
            </section>
            {index < panes.length - 1 && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t("common.split.resizePane")}
                data-split-divider={index}
                onPointerDown={onDividerPointerDown(index)}
                onPointerMove={onDividerPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className="w-1.5 shrink-0 cursor-col-resize touch-none bg-border/40 hover:bg-accent/50"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
