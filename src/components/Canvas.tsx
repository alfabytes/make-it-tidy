import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { Plus, Smartphone, Sparkles, SunMedium } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BridgeClient } from "../lib/bridgeClient";
import type { LayoutDiff, OverCapacityEntry } from "../state/diff";
import type { EditorAction, EditorState } from "../state/editorReducer";
import type { AppMetadata, FolderItem, LayoutModel, PageItem } from "../state/types";
import { AppTile } from "./AppTile";
import { DockBar } from "./DockBar";
import { FolderPopover, type FolderMergeTarget } from "./FolderPopover";
import { FolderTile } from "./FolderTile";
import { PageFrame } from "./PageFrame";
import { SelectionBar } from "./SelectionBar";

export interface CanvasProps {
  state: EditorState;
  diff: LayoutDiff;
  metadata: Record<string, AppMetadata>;
  udid: string;
  client: BridgeClient;
  iconRevision?: number;
  wallpaperRevision?: number;
  wallpaperAvailable: boolean;
  dispatch: React.Dispatch<EditorAction>;
  onWidgetSlotsChange?: (pageIndex: number, slots: number) => void;
}

interface ActiveDragState {
  kind: "app" | "folder-app" | "folder";
  item: PageItem;
  container: "page" | "dock" | "folder";
  pageIndex?: number;
  folderId?: string;
}

interface MarqueeState {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  active: boolean;
  additive: boolean;
  baseSelected: string[];
}

interface LocatedFolder {
  folder: FolderItem;
  container: "page" | "dock";
  pageIndex: number;
  index: number;
  locked: boolean;
  parentLabel: string;
}

interface LocatedTopItem {
  container: "page" | "dock";
  pageIndex: number;
  index: number;
  locked: boolean;
}

function findFolder(layout: LayoutModel, folderId: string): LocatedFolder | null {
  for (let i = 0; i < layout.dock.length; i += 1) {
    const item = layout.dock[i];
    if (item.type === "folder" && item.id === folderId) {
      return {
        folder: item,
        container: "dock",
        pageIndex: 0,
        index: i,
        locked: layout.dockLocked,
        parentLabel: "Dock",
      };
    }
  }
  for (const page of layout.pages) {
    for (let i = 0; i < page.items.length; i += 1) {
      const item = page.items[i];
      if (item.type === "folder" && item.id === folderId) {
        return {
          folder: item,
          container: "page",
          pageIndex: page.index,
          index: i,
          locked: page.locked,
          parentLabel: `Page ${page.index}`,
        };
      }
    }
  }
  return null;
}

function findTopItem(layout: LayoutModel, itemId: string): LocatedTopItem | null {
  for (let i = 0; i < layout.dock.length; i += 1) {
    if (layout.dock[i].id === itemId) {
      return { container: "dock", pageIndex: 0, index: i, locked: layout.dockLocked };
    }
  }
  for (const page of layout.pages) {
    for (let i = 0; i < page.items.length; i += 1) {
      if (page.items[i].id === itemId) {
        return {
          container: "page",
          pageIndex: page.index,
          index: i,
          locked: page.locked,
        };
      }
    }
  }
  return null;
}

function dropPriority(kind: string | undefined): number {
  switch (kind) {
    case "folder-slot":
      return 1;
    case "app":
      return 2;
    case "folder":
      return 3;
    case "page-slot":
    case "dock-slot":
      return 4;
    case "folder-panel":
      return 5;
    case "page":
    case "dock":
      return 6;
    case "folder-out":
      return 7;
    default:
      return 99;
  }
}

function createCanvasCollisionDetection(openFolderId: string | null): CollisionDetection {
  return (args) => {
    const activeItemId = (args.active.data.current as { item?: { id?: string } } | undefined)?.item
      ?.id;

    const isValidCandidate = (id: string | number) => {
      const container = args.droppableContainers.find((c) => c.id === id);
      const data = container?.data.current as
        | { kind?: string; itemId?: string; folderId?: string; locked?: boolean }
        | undefined;
      if (!data || data.locked) return false;
      if (openFolderId !== null) {
        if (
          data.kind !== "folder-slot" &&
          data.kind !== "folder-panel" &&
          data.kind !== "folder-out"
        ) {
          return false;
        }
        if (data.folderId !== openFolderId) return false;
      }
      if (activeItemId) {
        if (data.kind === "app" && data.itemId === activeItemId) return false;
        if (data.kind === "folder-slot" && data.itemId === activeItemId) return false;
        if (data.kind === "folder" && data.folderId === activeItemId) return false;
      }
      return true;
    };

    const getPriority = (id: string | number) => {
      const container = args.droppableContainers.find((c) => c.id === id);
      const data = container?.data.current as { kind?: string } | undefined;
      return dropPriority(data?.kind);
    };

    const pointerHits = pointerWithin(args).filter((c) => isValidCandidate(c.id));
    if (pointerHits.length > 0) {
      pointerHits.sort((a, b) => getPriority(a.id) - getPriority(b.id));
      return [pointerHits[0]];
    }

    const rectHits = rectIntersection(args).filter((c) => {
      if (!isValidCandidate(c.id)) return false;
      const container = args.droppableContainers.find((dc) => dc.id === c.id);
      const data = container?.data.current as { kind?: string } | undefined;
      return data?.kind !== "folder-out";
    });
    if (rectHits.length > 0) {
      rectHits.sort((a, b) => getPriority(a.id) - getPriority(b.id));
      return [rectHits[0]];
    }

    return [];
  };
}

export function Canvas({
  state,
  diff,
  metadata,
  udid,
  client,
  iconRevision,
  wallpaperRevision,
  wallpaperAvailable,
  dispatch,
  onWidgetSlotsChange,
}: CanvasProps) {
  const [wallpaperDim, setWallpaperDim] = useState(true);
  const [wallpaperBlur, setWallpaperBlur] = useState(false);
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);

  const canvasRootRef = useRef<HTMLDivElement | null>(null);
  const anchorIdRef = useRef<string | null>(null);
  const marqueeRef = useRef<MarqueeState | null>(null);
  const suppressNextClickRef = useRef(false);
  const selectedIdsRef = useRef<string[]>(state.selectedIds);
  marqueeRef.current = marquee;
  selectedIdsRef.current = state.selectedIds;

  const collisionDetection = useMemo(
    () => createCanvasCollisionDetection(state.openFolderId),
    [state.openFolderId],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );

  const draft = state.draft;

  const selectedSet = useMemo(() => new Set(state.selectedIds), [state.selectedIds]);
  const missingSet = useMemo(() => new Set(state.missingBackupIds), [state.missingBackupIds]);

  const overCapacityByPage = useMemo(() => {
    const map = new Map<number, OverCapacityEntry>();
    for (const entry of diff.overCapacityPages) {
      map.set(entry.pageIndex, entry);
    }
    return map;
  }, [diff.overCapacityPages]);

  const wallpaperUrl = useMemo(
    () => (wallpaperAvailable && udid ? client.wallpaperUrl(udid, wallpaperRevision) : null),
    [wallpaperAvailable, udid, client, wallpaperRevision],
  );

  const flatTopLevelOrder = useMemo(() => {
    if (!draft) return [] as string[];
    const ids: string[] = [];
    for (const page of draft.pages) {
      for (const item of page.items) {
        ids.push(item.id);
      }
    }
    for (const item of draft.dock) {
      ids.push(item.id);
    }
    return ids;
  }, [draft]);

  const openFolderInfo = useMemo(() => {
    if (!draft || !state.openFolderId) return null;
    return findFolder(draft, state.openFolderId);
  }, [draft, state.openFolderId]);

  const otherUnlockedFolders = useMemo<FolderMergeTarget[]>(() => {
    if (!draft || !openFolderInfo) return [];
    const targets: FolderMergeTarget[] = [];
    const scan = (items: PageItem[], locationLabel: string, locked: boolean) => {
      if (locked) return;
      for (const item of items) {
        if (item.type === "folder" && item.id !== openFolderInfo.folder.id) {
          targets.push({
            id: item.id,
            displayName: item.displayName,
            locationLabel,
            count: item.apps.length,
          });
        }
      }
    };
    for (const page of draft.pages) {
      scan(page.items, `Page ${page.index}`, page.locked);
    }
    scan(draft.dock, "Dock", draft.dockLocked);
    return targets;
  }, [draft, openFolderInfo]);

  const handleSelectItem = useCallback(
    (id: string, event: React.MouseEvent) => {
      if (!draft) return;

      const isToggle = event.metaKey || event.ctrlKey;
      const isRange = event.shiftKey;

      if (isRange && anchorIdRef.current) {
        // Range-select within the open folder if both IDs live there; otherwise across top-level order.
        const pool =
          openFolderInfo &&
          openFolderInfo.folder.apps.some((a) => a.id === id) &&
          openFolderInfo.folder.apps.some((a) => a.id === anchorIdRef.current)
            ? openFolderInfo.folder.apps.map((a) => a.id)
            : flatTopLevelOrder;

        const a = pool.indexOf(anchorIdRef.current);
        const b = pool.indexOf(id);
        if (a >= 0 && b >= 0) {
          const [start, end] = a <= b ? [a, b] : [b, a];
          const rangeIds = pool.slice(start, end + 1);
          const next = isToggle
            ? Array.from(new Set([...state.selectedIds, ...rangeIds]))
            : rangeIds;
          dispatch({ type: "SET_SELECTION", ids: next });
          return;
        }
      }

      if (isToggle) {
        const exists = state.selectedIds.includes(id);
        const next = exists
          ? state.selectedIds.filter((existing) => existing !== id)
          : [...state.selectedIds, id];
        anchorIdRef.current = id;
        dispatch({ type: "SET_SELECTION", ids: next });
        return;
      }

      anchorIdRef.current = id;
      dispatch({ type: "SET_SELECTION", ids: [id] });
    },
    [draft, openFolderInfo, flatTopLevelOrder, state.selectedIds, dispatch],
  );

  // Marquee multi-select tracking
  const handleMarqueeStart = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || activeDrag) return;
      const additive = event.shiftKey || event.metaKey || event.ctrlKey;
      const start: MarqueeState = {
        startX: event.clientX,
        startY: event.clientY,
        currX: event.clientX,
        currY: event.clientY,
        active: false,
        additive,
        baseSelected: additive ? state.selectedIds : [],
      };
      marqueeRef.current = start;
      setMarquee(start);
    },
    [activeDrag, state.selectedIds],
  );

  useEffect(() => {
    if (!marquee) return;

    const onMove = (event: PointerEvent) => {
      const current = marqueeRef.current;
      if (!current) return;
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const isActive = current.active || Math.hypot(dx, dy) > 6;
      const next: MarqueeState = {
        ...current,
        currX: event.clientX,
        currY: event.clientY,
        active: isActive,
      };
      marqueeRef.current = next;
      setMarquee(next);

      if (!isActive || !canvasRootRef.current) return;
      const left = Math.min(next.startX, next.currX);
      const right = Math.max(next.startX, next.currX);
      const top = Math.min(next.startY, next.currY);
      const bottom = Math.max(next.startY, next.currY);

      const hits: string[] = [];
      const nodes = canvasRootRef.current.querySelectorAll<HTMLElement>("[data-selectable-id]");
      nodes.forEach((node) => {
        if (node.dataset.selectableLocked === "true") return;
        const rect = node.getBoundingClientRect();
        const overlaps =
          rect.right >= left && rect.left <= right && rect.bottom >= top && rect.top <= bottom;
        if (overlaps && node.dataset.selectableId) {
          hits.push(node.dataset.selectableId);
        }
      });

      const merged = next.additive
        ? Array.from(new Set([...next.baseSelected, ...hits]))
        : hits;
      dispatch({ type: "SET_SELECTION", ids: merged });
    };

    const onUp = () => {
      const current = marqueeRef.current;
      if (current?.active) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      } else if (current && !current.additive && selectedIdsRef.current.length > 0) {
        dispatch({ type: "SET_SELECTION", ids: [] });
      }
      marqueeRef.current = null;
      setMarquee(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [Boolean(marquee), dispatch]);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as ActiveDragState | undefined;
    if (!data?.item) return;
    setActiveDrag(data);
    setMarquee(null);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const drag = activeDrag ?? (event.active.data.current as ActiveDragState | undefined);
      setActiveDrag(null);
      if (!draft || !drag || !event.over) return;

      const overData = event.over.data.current as
        | {
            kind?: string;
            itemId?: string;
            folderId?: string;
            pageIndex?: number;
            index?: number;
            slotIndex?: number;
            locked?: boolean;
          }
        | undefined;
      if (!overData || overData.locked) return;

      const draggedItemId = drag.item.id;
      const isDraggedFolder = drag.kind === "folder";

      switch (overData.kind) {
        case "folder-slot": {
          if (isDraggedFolder || !overData.folderId) return;
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: {
              kind: "folder",
              folderId: overData.folderId,
              index: overData.slotIndex,
            },
          });
          return;
        }

        case "folder-panel": {
          if (isDraggedFolder || !overData.folderId) return;
          if (drag.container === "folder" && drag.folderId === overData.folderId) return;
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: { kind: "folder", folderId: overData.folderId },
          });
          return;
        }

        case "folder-out": {
          if (drag.kind !== "folder-app" || !overData.folderId) return;
          const loc = findFolder(draft, overData.folderId);
          if (!loc || loc.locked) return;
          if (loc.container === "dock") {
            dispatch({
              type: "MOVE_ITEM",
              itemId: draggedItemId,
              target: { kind: "dock", index: loc.index + 1 },
            });
          } else {
            dispatch({
              type: "MOVE_ITEM",
              itemId: draggedItemId,
              target: { kind: "page", pageIndex: loc.pageIndex, index: loc.index + 1 },
            });
          }
          return;
        }

        case "app": {
          const targetId = overData.itemId;
          if (!targetId || targetId === draggedItemId) return;
          if (isDraggedFolder) {
            const targetLoc = findTopItem(draft, targetId);
            if (!targetLoc || targetLoc.locked) return;
            dispatch({
              type: "MOVE_ITEM",
              itemId: draggedItemId,
              target:
                targetLoc.container === "dock"
                  ? { kind: "dock", index: targetLoc.index }
                  : { kind: "page", pageIndex: targetLoc.pageIndex, index: targetLoc.index },
            });
            return;
          }
          dispatch({
            type: "CREATE_FOLDER_FROM_DROP",
            sourceId: draggedItemId,
            targetId,
          });
          return;
        }

        case "folder": {
          const targetFolderId = overData.folderId;
          if (!targetFolderId || targetFolderId === draggedItemId) return;
          if (drag.container === "folder" && drag.folderId === targetFolderId) return;
          if (isDraggedFolder) {
            dispatch({
              type: "MERGE_FOLDERS",
              sourceFolderId: draggedItemId,
              targetFolderId,
            });
            return;
          }
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: { kind: "folder", folderId: targetFolderId },
          });
          return;
        }

        case "page-slot": {
          if (overData.pageIndex === undefined) return;
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: {
              kind: "page",
              pageIndex: overData.pageIndex,
              index: overData.index,
            },
          });
          return;
        }

        case "page": {
          if (overData.pageIndex === undefined) return;
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: { kind: "page", pageIndex: overData.pageIndex },
          });
          return;
        }

        case "dock-slot": {
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: { kind: "dock", index: overData.index },
          });
          return;
        }

        case "dock": {
          dispatch({
            type: "MOVE_ITEM",
            itemId: draggedItemId,
            target: { kind: "dock" },
          });
          return;
        }
      }
    },
    [activeDrag, draft, dispatch],
  );

  if (!draft) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[#0d0e11] text-neutral-400">
        <Smartphone className="h-10 w-10 text-neutral-600" />
        <p className="mt-3 text-sm font-medium text-neutral-300">No layout loaded yet</p>
        <p className="mt-1 text-xs text-neutral-500">
          Connect an iPhone to visualize and organize its Home Screen.
        </p>
      </div>
    );
  }

  const totalApps = (() => {
    let count = 0;
    const scan = (items: PageItem[]) => {
      for (const item of items) {
        count += item.type === "app" ? 1 : item.apps.length;
      }
    };
    scan(draft.dock);
    for (const page of draft.pages) scan(page.items);
    return count;
  })();

  const addPageHeight = draft.metrics.rows * 76 + (draft.metrics.rows - 1) * 10 + 36;
  const marqueeRect =
    marquee && marquee.active
      ? {
          left: Math.min(marquee.startX, marquee.currX),
          top: Math.min(marquee.startY, marquee.currY),
          width: Math.abs(marquee.currX - marquee.startX),
          height: Math.abs(marquee.currY - marquee.startY),
        }
      : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveDrag(null)}
    >
      <div
        ref={canvasRootRef}
        onClick={() => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            return;
          }
          if (state.selectedIds.length > 0 && !marquee?.active) {
            dispatch({ type: "SET_SELECTION", ids: [] });
          }
        }}
        className="relative flex h-full w-full flex-col overflow-hidden bg-[#0c0d10]"
        style={{
          backgroundImage:
            "radial-gradient(circle at 18% 12%, rgba(56,189,248,0.08) 0%, transparent 42%), radial-gradient(circle at 82% 24%, rgba(168,85,247,0.07) 0%, transparent 46%), radial-gradient(circle at 50% 95%, rgba(16,185,129,0.06) 0%, transparent 44%)",
        }}
      >
        {/* Subtle Canvas Toolbar */}
        <div
          onClick={(event) => event.stopPropagation()}
          className="flex shrink-0 items-center justify-between gap-4 border-b border-white/[0.07] bg-neutral-950/60 px-5 py-2 backdrop-blur-xl"
        >
          <div className="flex items-center gap-3 text-xs text-neutral-400">
            <span className="font-medium text-neutral-200 tabular-nums">
              {draft.pages.length} {draft.pages.length === 1 ? "page" : "pages"}
            </span>
            <span className="text-neutral-600">·</span>
            <span className="tabular-nums">{totalApps} apps</span>
            <span className="hidden text-neutral-600 sm:inline">·</span>
            <span className="hidden text-[11px] text-neutral-500 sm:inline">
              ⌘-click select · ⇧-click range · Drag empty area for marquee
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={wallpaperDim}
              onClick={() => setWallpaperDim((v) => !v)}
              title="Toggle wallpaper dimming for icon readability"
              className={[
                "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition",
                wallpaperDim
                  ? "border-sky-400/40 bg-sky-500/15 text-sky-200"
                  : "border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white",
              ].join(" ")}
            >
              <SunMedium className="h-3.5 w-3.5" />
              Dim
            </button>
            <button
              type="button"
              aria-pressed={wallpaperBlur}
              onClick={() => setWallpaperBlur((v) => !v)}
              title="Toggle wallpaper blur for icon readability"
              className={[
                "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition",
                wallpaperBlur
                  ? "border-sky-400/40 bg-sky-500/15 text-sky-200"
                  : "border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white",
              ].join(" ")}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Blur
            </button>
          </div>
        </div>

        {/* Horizontal Page Strip */}
        <div
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const target = event.target as HTMLElement;
            if (
              target.closest("[data-dnd-item]") ||
              target.closest("button, input, select, section")
            ) {
              return;
            }
            handleMarqueeStart(event);
          }}
          className="flex min-h-0 flex-1 items-start gap-6 overflow-x-auto overflow-y-auto px-8 pb-6 pt-6"
        >
          {draft.pages.map((page) => (
            <PageFrame
              key={page.index}
              page={page}
              metrics={draft.metrics}
              overCapacity={overCapacityByPage.get(page.index)}
              canReorderLeft={diff.canReorderPage(page.index, -1)}
              canReorderRight={diff.canReorderPage(page.index, 1)}
              canRemove={diff.canRemovePage(page.index)}
              udid={udid}
              client={client}
              iconRevision={iconRevision}
              wallpaperUrl={wallpaperUrl}
              wallpaperDim={wallpaperDim}
              wallpaperBlur={wallpaperBlur}
              metadata={metadata}
              selectedIds={selectedSet}
              missingIds={missingSet}
              onOpenFolder={(folderId) => dispatch({ type: "OPEN_FOLDER", folderId })}
              onSelectItem={handleSelectItem}
              onWidgetSlotsChange={onWidgetSlotsChange}
              onMarqueeStart={handleMarqueeStart}
              dispatch={dispatch}
            />
          ))}

          {/* Add Page card */}
          <div className="flex shrink-0 flex-col gap-2.5 pt-[76px]">
            <button
              type="button"
              onClick={() => dispatch({ type: "ADD_EMPTY_PAGE" })}
              style={{ height: `${addPageHeight}px` }}
              className="group flex w-[180px] flex-col items-center justify-center gap-2 rounded-[38px] border border-dashed border-white/15 bg-white/[0.02] text-neutral-400 transition hover:border-sky-400/50 hover:bg-sky-500/[0.06] hover:text-sky-200"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/15 bg-white/5 transition group-hover:scale-105 group-hover:border-sky-400/50 group-hover:bg-sky-500/20">
                <Plus className="h-5 w-5" />
              </span>
              <span className="text-xs font-semibold">+ Add Page</span>
              <span className="text-[10px] text-neutral-500">
                Create an empty page
              </span>
            </button>
          </div>
        </div>

        {/* Bottom Dock + Floating SelectionBar */}
        <div
          onClick={(event) => event.stopPropagation()}
          className="pointer-events-none relative flex shrink-0 flex-col items-center gap-2.5 border-t border-white/[0.06] bg-gradient-to-t from-black/75 via-neutral-950/60 to-transparent px-4 pb-4 pt-3"
        >
          {state.selectedIds.length > 0 && (
            <div className="pointer-events-auto absolute bottom-full left-1/2 z-50 mb-3 -translate-x-1/2">
              <SelectionBar
                selectedIds={state.selectedIds}
                layout={draft}
                dispatch={dispatch}
              />
            </div>
          )}

          <div className="pointer-events-auto">
            <DockBar
              items={draft.dock}
              dockMax={draft.metrics.dockMax}
              metrics={draft.metrics}
              locked={draft.dockLocked}
              overCapacity={overCapacityByPage.get(0)}
              udid={udid}
              client={client}
              metadata={metadata}
              iconRevision={iconRevision}
              selectedIds={selectedSet}
              missingIds={missingSet}
              onOpenFolder={(folderId) => dispatch({ type: "OPEN_FOLDER", folderId })}
              onSelectItem={handleSelectItem}
              dispatch={dispatch}
            />
          </div>
        </div>

        {/* Marquee selection rectangle */}
        {marqueeRect && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed z-50 rounded border border-sky-400/80 bg-sky-400/15"
            style={{
              left: `${marqueeRect.left}px`,
              top: `${marqueeRect.top}px`,
              width: `${marqueeRect.width}px`,
              height: `${marqueeRect.height}px`,
            }}
          />
        )}

        {/* Open 3x3 glassmorphic folder popover */}
        {openFolderInfo && (
          <FolderPopover
            key={openFolderInfo.folder.id}
            folder={openFolderInfo.folder}
            locked={openFolderInfo.locked}
            metrics={draft.metrics}
            parentLabel={openFolderInfo.parentLabel}
            otherUnlockedFolders={otherUnlockedFolders}
            udid={udid}
            client={client}
            metadata={metadata}
            iconRevision={iconRevision}
            selectedIds={selectedSet}
            missingIds={missingSet}
            activeDragKind={activeDrag?.kind}
            onClose={() => dispatch({ type: "OPEN_FOLDER", folderId: null })}
            onSelectItem={handleSelectItem}
            dispatch={dispatch}
          />
        )}
      </div>

      {/* Smooth floating drag ghost */}
      <DragOverlay dropAnimation={null}>
        {activeDrag ? (
          <div className="w-[70px]">
            {activeDrag.item.type === "folder" ? (
              <FolderTile
                folder={activeDrag.item}
                metrics={draft.metrics}
                udid={udid}
                client={client}
                metadata={metadata}
                iconRevision={iconRevision}
                missingIds={missingSet}
                container="page"
                isOverlay
                onOpen={() => {}}
              />
            ) : (
              <AppTile
                item={activeDrag.item}
                udid={udid}
                client={client}
                metadata={metadata[activeDrag.item.id]}
                iconRevision={iconRevision}
                missing={missingSet.has(activeDrag.item.id)}
                container="page"
                isOverlay
              />
            )}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
