import { useDroppable } from "@dnd-kit/core";
import { AlertTriangle, Lock, Unlock } from "lucide-react";
import type { BridgeClient } from "../lib/bridgeClient";
import type { OverCapacityEntry } from "../state/diff";
import type { EditorAction } from "../state/editorReducer";
import type { AppMetadata, DeviceMetrics, PageItem } from "../state/types";
import { AppTile } from "./AppTile";
import { FolderTile } from "./FolderTile";

export interface DockBarProps {
  items: PageItem[];
  dockMax: number;
  metrics: DeviceMetrics;
  locked: boolean;
  overCapacity?: OverCapacityEntry;
  udid: string;
  client: BridgeClient;
  metadata: Record<string, AppMetadata>;
  iconRevision?: number;
  selectedIds: ReadonlySet<string>;
  missingIds: ReadonlySet<string>;
  onOpenFolder: (folderId: string) => void;
  onSelectItem: (id: string, event: React.MouseEvent) => void;
  dispatch: React.Dispatch<EditorAction>;
}

interface EmptyDockSlotProps {
  slotIndex: number;
  locked: boolean;
}

function EmptyDockSlot({ slotIndex, locked }: EmptyDockSlotProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `drop:dock-slot:${slotIndex}`,
    data: {
      kind: "dock-slot",
      index: slotIndex,
      locked,
    },
    disabled: locked,
  });

  return (
    <div
      ref={setNodeRef}
      className={[
        "h-[62px] w-[62px] shrink-0 rounded-[15px] border border-dashed transition-colors",
        isOver
          ? "border-sky-300/90 bg-sky-400/25"
          : "border-white/15 bg-white/[0.04]",
      ].join(" ")}
    />
  );
}

export function DockBar({
  items,
  dockMax,
  metrics,
  locked,
  overCapacity,
  udid,
  client,
  metadata,
  iconRevision,
  selectedIds,
  missingIds,
  onOpenFolder,
  onSelectItem,
  dispatch,
}: DockBarProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: "drop:dock",
    data: {
      kind: "dock",
      locked,
    },
    disabled: locked,
  });

  const effectiveOverflow =
    overCapacity ??
    (items.length > dockMax
      ? { pageIndex: 0, count: items.length, capacity: dockMax }
      : undefined);

  const emptyCount = Math.max(0, dockMax - items.length);

  return (
    <div className="flex flex-col items-center gap-1.5">
      {effectiveOverflow && (
        <div
          role="alert"
          className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/50 bg-rose-500/20 px-3 py-1 text-[11px] font-semibold tabular-nums text-rose-100 backdrop-blur-md"
        >
          <AlertTriangle className="h-3.5 w-3.5 text-rose-300" />
          Dock overflow: {effectiveOverflow.count} / {effectiveOverflow.capacity} slots
        </div>
      )}

      <div
        ref={setNodeRef}
        aria-label="Dock"
        className={[
          "flex items-center gap-2 rounded-[30px] border px-3.5 py-2.5 shadow-[0_18px_48px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-2xl transition-[border-color,background-color,box-shadow] duration-150",
          locked
            ? "border-amber-400/40 bg-white/[0.11]"
            : isOver
              ? "border-sky-300/80 bg-white/20 ring-2 ring-sky-400/45"
              : effectiveOverflow
                ? "border-rose-400/60 bg-white/14"
                : "border-white/20 bg-white/14",
        ].join(" ")}
      >
        <div className="flex items-center gap-2">
          {items.map((item, idx) => {
            const isOverflowItem = idx >= dockMax;
            if (item.type === "folder") {
              return (
                <div key={item.id} className="w-[62px] shrink-0">
                  <FolderTile
                    folder={item}
                    metrics={metrics}
                    udid={udid}
                    client={client}
                    metadata={metadata}
                    iconRevision={iconRevision}
                    missingIds={missingIds}
                    selected={selectedIds.has(item.id)}
                    overflowed={isOverflowItem}
                    locked={locked}
                    container="dock"
                    hideLabel
                    onOpen={onOpenFolder}
                    onSelect={onSelectItem}
                  />
                </div>
              );
            }
            return (
              <div key={item.id} className="w-[62px] shrink-0">
                <AppTile
                  item={item}
                  udid={udid}
                  client={client}
                  metadata={metadata[item.id]}
                  iconRevision={iconRevision}
                  selected={selectedIds.has(item.id)}
                  missing={missingIds.has(item.id)}
                  overflowed={isOverflowItem}
                  locked={locked}
                  container="dock"
                  hideLabel
                  onSelect={onSelectItem}
                />
              </div>
            );
          })}

          {Array.from({ length: emptyCount }).map((_, idx) => (
            <EmptyDockSlot
              key={`dock-empty-${items.length + idx}`}
              slotIndex={items.length + idx}
              locked={locked}
            />
          ))}
        </div>

        <div className="mx-1 h-9 w-px bg-white/15" />

        <button
          type="button"
          aria-label={locked ? "Unlock Dock" : "Lock Dock"}
          aria-pressed={locked}
          title={
            locked
              ? "Dock is locked — click to unlock"
              : "Lock Dock to protect it from edits"
          }
          onClick={() => dispatch({ type: "TOGGLE_DOCK_LOCK" })}
          className={[
            "flex h-9 shrink-0 items-center gap-1.5 rounded-2xl border px-2.5 text-[11px] font-medium transition",
            locked
              ? "border-amber-400/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
              : "border-white/15 bg-white/10 text-neutral-200 hover:bg-white/20 hover:text-white",
          ].join(" ")}
        >
          {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
          <span>{locked ? "Locked" : "Dock"}</span>
        </button>
      </div>
    </div>
  );
}
