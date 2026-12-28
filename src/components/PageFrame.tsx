import { useDroppable } from "@dnd-kit/core";
import {
  ChevronLeft,
  ChevronRight,
  Lock,
  Minus,
  Plus,
  Trash2,
  Unlock,
  AlertTriangle,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { BridgeClient } from "../lib/bridgeClient";
import { isWidgetPinned, pageCapacity, type OverCapacityEntry } from "../state/diff";
import type { EditorAction } from "../state/editorReducer";
import type { AppMetadata, DeviceMetrics, PageModel } from "../state/types";
import { AppTile } from "./AppTile";
import { FolderTile } from "./FolderTile";

export interface PageFrameProps {
  page: PageModel;
  metrics: DeviceMetrics;
  overCapacity?: OverCapacityEntry;
  canReorderLeft: boolean;
  canReorderRight: boolean;
  canRemove: boolean;
  udid: string;
  client: BridgeClient;
  iconRevision?: number;
  wallpaperUrl: string | null;
  wallpaperDim: boolean;
  wallpaperBlur: boolean;
  metadata: Record<string, AppMetadata>;
  selectedIds: ReadonlySet<string>;
  missingIds: ReadonlySet<string>;
  onOpenFolder: (folderId: string) => void;
  onSelectItem: (id: string, event: React.MouseEvent) => void;
  onWidgetSlotsChange?: (pageIndex: number, slots: number) => void;
  onMarqueeStart?: (event: React.PointerEvent<HTMLDivElement>) => void;
  dispatch: React.Dispatch<EditorAction>;
}

interface EmptyPageSlotProps {
  pageIndex: number;
  slotIndex: number;
  locked: boolean;
}

function EmptyPageSlot({ pageIndex, slotIndex, locked }: EmptyPageSlotProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `drop:page-slot:${pageIndex}:${slotIndex}`,
    data: {
      kind: "page-slot",
      pageIndex,
      index: slotIndex,
      locked,
    },
    disabled: locked,
  });

  return (
    <div
      ref={setNodeRef}
      data-empty-slot="true"
      className={[
        "h-[76px] w-full rounded-2xl border transition-colors duration-150",
        isOver
          ? "border-dashed border-sky-300/90 bg-sky-400/20"
          : "border-transparent bg-transparent",
      ].join(" ")}
    />
  );
}

const DEFAULT_WALLPAPER_GRADIENT =
  "radial-gradient(circle at 20% 15%, #2b3a67 0%, transparent 55%), radial-gradient(circle at 82% 28%, #4c2d59 0%, transparent 50%), radial-gradient(circle at 50% 88%, #163a4a 0%, transparent 58%), linear-gradient(165deg, #101423 0%, #171525 50%, #0d1520 100%)";

export function PageFrame({
  page,
  metrics,
  overCapacity,
  canReorderLeft,
  canReorderRight,
  canRemove,
  udid,
  client,
  iconRevision,
  wallpaperUrl,
  wallpaperDim,
  wallpaperBlur,
  metadata,
  selectedIds,
  missingIds,
  onOpenFolder,
  onSelectItem,
  onWidgetSlotsChange,
  onMarqueeStart,
  dispatch,
}: PageFrameProps) {
  const [wallpaperFailed, setWallpaperFailed] = useState(false);

  useEffect(() => {
    setWallpaperFailed(false);
  }, [wallpaperUrl]);

  const { setNodeRef: setPageDropRef, isOver: isOverPage } = useDroppable({
    id: `drop:page:${page.index}`,
    data: {
      kind: "page",
      pageIndex: page.index,
      locked: page.locked,
    },
    disabled: page.locked,
  });

  const cols = Math.max(1, metrics.cols);
  const rows = Math.max(1, metrics.rows);
  const maxSlots = cols * rows;
  const capacity = pageCapacity(page, metrics);
  const effectiveOverflow =
    overCapacity ??
    (page.items.length > capacity
      ? { pageIndex: page.index, count: page.items.length, capacity }
      : undefined);

  const pinned = isWidgetPinned(page);
  const reserved = Math.max(0, Math.min(page.reservedWidgetSlots, maxSlots));
  const emptySlotsCount = Math.max(0, capacity - page.items.length);

  const leftDisabled = page.locked || !canReorderLeft;
  const rightDisabled = page.locked || !canReorderRight;
  const deleteDisabled = page.locked || !canRemove;

  const setWidgetSlots = (nextSlots: number) => {
    const clamped = Math.max(0, Math.min(maxSlots, nextSlots));
    if (clamped === page.reservedWidgetSlots) return;
    dispatch({ type: "SET_WIDGET_SLOTS", pageIndex: page.index, slots: clamped });
    onWidgetSlotsChange?.(page.index, clamped);
  };

  const showLiveWallpaper = Boolean(wallpaperUrl) && !wallpaperFailed;

  // Compute grid geometry for the shaded widget reservation block so total grid cells equal `reserved`.
  const fullWidgetRows = reserved > cols ? Math.floor(reserved / cols) : 0;
  const remainderWidgetSlots = reserved > cols ? reserved % cols : 0;
  const widgetMainColSpan = reserved <= cols ? reserved : cols;
  const widgetMainRowSpan = reserved <= cols ? 1 : fullWidgetRows;
  const widgetMainMinHeight = widgetMainRowSpan * 76 + (widgetMainRowSpan - 1) * 10;
  const widgetLabel =
    reserved === 1 ? "Widgets (1 slot reserved)" : `Widgets (${reserved} slots reserved)`;

  const reorderLeftTitle = page.locked
    ? "Unlock page to reorder"
    : !canReorderLeft
      ? pinned
        ? "Pinned by widget rules"
        : "Cannot move page further left"
      : `Move Page ${page.index} left`;

  const reorderRightTitle = page.locked
    ? "Unlock page to reorder"
    : !canReorderRight
      ? pinned
        ? "Pinned by widget rules"
        : "Cannot move page further right"
      : `Move Page ${page.index} right`;

  const deleteTitle = page.locked
    ? "Unlock page to delete"
    : !canRemove
      ? pinned
        ? "Pinned by widget rules"
        : page.items.length > 0
          ? "Only empty pages can be deleted"
          : "Cannot delete page before a locked or widget-pinned page"
      : `Delete empty Page ${page.index}`;

  const frameWidth = cols * 70 + (cols - 1) * 10 + 36;

  return (
    <section
      aria-label={`Page ${page.index}`}
      data-page-index={page.index}
      className="flex shrink-0 flex-col gap-2.5 select-none"
      style={{ width: `${frameWidth}px` }}
    >
      {/* Page Header */}
      <div className="flex flex-col gap-1.5 rounded-2xl border border-white/10 bg-neutral-900/75 px-3 py-2 backdrop-blur-xl">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold tracking-tight text-white">
              Page {page.index}
            </h2>
            <button
              type="button"
              aria-label={page.locked ? `Unlock Page ${page.index}` : `Lock Page ${page.index}`}
              aria-pressed={page.locked}
              title={
                page.locked
                  ? `Page ${page.index} is locked — click to unlock`
                  : `Lock Page ${page.index} to protect it from edits`
              }
              onClick={() => dispatch({ type: "TOGGLE_PAGE_LOCK", pageIndex: page.index })}
              className={[
                "inline-flex h-6 items-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium transition",
                page.locked
                  ? "border-amber-400/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                  : "border-white/10 bg-white/5 text-neutral-300 hover:bg-white/15 hover:text-white",
              ].join(" ")}
            >
              {page.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
              {page.locked ? "Locked" : "Lock"}
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label={`Move Page ${page.index} left`}
              title={reorderLeftTitle}
              disabled={leftDisabled}
              onClick={() =>
                dispatch({ type: "REORDER_PAGE", pageIndex: page.index, dir: -1 })
              }
              className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-neutral-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Move Page ${page.index} right`}
              title={reorderRightTitle}
              disabled={rightDisabled}
              onClick={() =>
                dispatch({ type: "REORDER_PAGE", pageIndex: page.index, dir: 1 })
              }
              className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-neutral-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Delete Page ${page.index}`}
              title={deleteTitle}
              disabled={deleteDisabled}
              onClick={() =>
                dispatch({ type: "REMOVE_EMPTY_PAGE", pageIndex: page.index })
              }
              className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-neutral-300 transition hover:border-rose-400/40 hover:bg-rose-500/20 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Widget slots stepper row */}
        <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-1.5">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-neutral-300">
              Widgets
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={`Decrease widget slots on Page ${page.index}`}
                title={page.locked ? "Unlock page to adjust widget slots" : "Decrease reserved widget slots"}
                disabled={page.locked || page.reservedWidgetSlots <= 0}
                onClick={() => setWidgetSlots(page.reservedWidgetSlots - 1)}
                className="flex h-5 w-5 items-center justify-center rounded-md border border-white/10 bg-white/5 text-neutral-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-30"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-5 text-center text-[11px] font-semibold tabular-nums text-neutral-100">
                {page.reservedWidgetSlots}
              </span>
              <button
                type="button"
                aria-label={`Increase widget slots on Page ${page.index}`}
                title={page.locked ? "Unlock page to adjust widget slots" : "Increase reserved widget slots"}
                disabled={page.locked || page.reservedWidgetSlots >= maxSlots}
                onClick={() => setWidgetSlots(page.reservedWidgetSlots + 1)}
                className="flex h-5 w-5 items-center justify-center rounded-md border border-white/10 bg-white/5 text-neutral-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-30"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>
          <span className="text-[10px] tabular-nums text-neutral-400">
            {capacity} app {capacity === 1 ? "slot" : "slots"}
          </span>
        </div>
      </div>

      {/* Overflow banner */}
      {effectiveOverflow && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-400/50 bg-rose-500/20 px-3 py-1.5 text-rose-100 shadow-lg backdrop-blur-md"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tabular-nums">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-300" />
            <span>
              {effectiveOverflow.count} / {effectiveOverflow.capacity} slots
            </span>
          </div>
          <button
            type="button"
            disabled={page.locked}
            onClick={() =>
              dispatch({ type: "SPILL_OVERFLOW", pageIndex: page.index })
            }
            className="rounded-lg border border-rose-300/40 bg-rose-500/40 px-2 py-0.5 text-[11px] font-semibold text-white transition hover:bg-rose-500/60 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Spill overflow
          </button>
        </div>
      )}

      {/* iPhone Home Screen Card */}
      <div
        ref={setPageDropRef}
        onPointerDown={(event) => {
          if (page.locked || event.button !== 0) return;
          const target = event.target as HTMLElement;
          if (target.closest("[data-dnd-item]") || target.closest("button, input, select")) {
            return;
          }
          onMarqueeStart?.(event);
        }}
        className={[
          "relative overflow-hidden rounded-[38px] border p-[18px] shadow-[0_24px_60px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.2)] transition-[box-shadow,border-color] duration-150",
          page.locked
            ? "border-amber-400/40 ring-1 ring-amber-400/20"
            : isOverPage
              ? "border-sky-300/75 ring-2 ring-sky-400/45"
              : effectiveOverflow
                ? "border-rose-400/60"
                : "border-white/15",
        ].join(" ")}
        style={{
          minHeight: `${rows * 76 + (rows - 1) * 10 + 36}px`,
        }}
      >
        {/* Wallpaper layer */}
        {showLiveWallpaper ? (
          <img
            src={wallpaperUrl ?? undefined}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => setWallpaperFailed(true)}
            className={[
              "pointer-events-none absolute inset-0 h-full w-full object-cover transition-[filter,transform] duration-200",
              wallpaperBlur ? "scale-105 blur-md" : "",
            ].join(" ")}
          />
        ) : (
          <div
            aria-hidden="true"
            className={[
              "pointer-events-none absolute inset-0 transition-[filter,transform] duration-200",
              wallpaperBlur ? "scale-105 blur-md" : "",
            ].join(" ")}
            style={{ background: DEFAULT_WALLPAPER_GRADIENT }}
          />
        )}

        {/* Readability dim overlay */}
        {wallpaperDim && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-black/42"
          />
        )}

        {/* Locked subtle sheen */}
        {page.locked && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-amber-950/12"
          />
        )}

        {/* App grid */}
        <div
          className="relative z-10 grid gap-x-[10px] gap-y-[10px]"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          }}
        >
          {reserved > 0 && (
            <>
              <div
                data-widget-reserved={reserved}
                style={{
                  gridColumn: `span ${widgetMainColSpan} / span ${widgetMainColSpan}`,
                  gridRow: `span ${widgetMainRowSpan} / span ${widgetMainRowSpan}`,
                  minHeight: `${widgetMainMinHeight}px`,
                }}
                className="flex flex-col items-center justify-center rounded-[22px] border border-dashed border-white/30 bg-neutral-950/40 px-3 text-center backdrop-blur-md"
              >
                <span className="text-[11px] font-semibold text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.65)]">
                  {widgetLabel}
                </span>
                <span className="mt-0.5 text-[10px] text-white/55">
                  Reserved at top of Page {page.index}
                </span>
              </div>

              {remainderWidgetSlots > 0 && (
                <div
                  aria-hidden="true"
                  style={{
                    gridColumn: `span ${remainderWidgetSlots} / span ${remainderWidgetSlots}`,
                    minHeight: "76px",
                  }}
                  className="flex items-center justify-center rounded-[20px] border border-dashed border-white/25 bg-neutral-950/35 px-2 text-center backdrop-blur-md"
                >
                  <span className="text-[10px] font-medium text-white/65 tabular-nums">
                    +{remainderWidgetSlots} widget
                  </span>
                </div>
              )}
            </>
          )}

          {page.items.map((item, idx) => {
            const isOverflowItem = idx >= capacity;
            if (item.type === "folder") {
              return (
                <FolderTile
                  key={item.id}
                  folder={item}
                  metrics={metrics}
                  udid={udid}
                  client={client}
                  metadata={metadata}
                  iconRevision={iconRevision}
                  missingIds={missingIds}
                  selected={selectedIds.has(item.id)}
                  overflowed={isOverflowItem}
                  locked={page.locked}
                  container="page"
                  pageIndex={page.index}
                  onOpen={onOpenFolder}
                  onSelect={onSelectItem}
                />
              );
            }
            return (
              <AppTile
                key={item.id}
                item={item}
                udid={udid}
                client={client}
                metadata={metadata[item.id]}
                iconRevision={iconRevision}
                selected={selectedIds.has(item.id)}
                missing={missingIds.has(item.id)}
                overflowed={isOverflowItem}
                locked={page.locked}
                container="page"
                pageIndex={page.index}
                onSelect={onSelectItem}
              />
            );
          })}

          {Array.from({ length: emptySlotsCount }).map((_, idx) => (
            <EmptyPageSlot
              key={`empty-${page.index}-${page.items.length + idx}`}
              pageIndex={page.index}
              slotIndex={page.items.length + idx}
              locked={page.locked}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
