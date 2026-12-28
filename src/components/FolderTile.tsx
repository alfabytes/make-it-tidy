import { useDraggable, useDroppable } from "@dnd-kit/core";
import type { BridgeClient } from "../lib/bridgeClient";
import type { AppMetadata, DeviceMetrics, FolderItem } from "../state/types";
import { AppIconGraphic } from "./AppTile";

export interface FolderDragData {
  kind: "folder";
  item: FolderItem;
  container: "page" | "dock";
  pageIndex?: number;
}

export interface FolderDropData {
  kind: "folder";
  folderId: string;
  container: "page" | "dock";
  pageIndex?: number;
  locked: boolean;
}

export interface FolderTileProps {
  folder: FolderItem;
  metrics: DeviceMetrics;
  udid: string;
  client: BridgeClient;
  metadata: Record<string, AppMetadata>;
  iconRevision?: number;
  missingIds?: ReadonlySet<string>;
  selected?: boolean;
  overflowed?: boolean;
  locked?: boolean;
  container: "page" | "dock";
  pageIndex?: number;
  hideLabel?: boolean;
  isOverlay?: boolean;
  onOpen: (folderId: string) => void;
  onSelect?: (id: string, event: React.MouseEvent) => void;
}

export function FolderTile({
  folder,
  metrics,
  udid,
  client,
  metadata,
  iconRevision,
  missingIds,
  selected = false,
  overflowed = false,
  locked = false,
  container,
  pageIndex,
  hideLabel = false,
  isOverlay = false,
  onOpen,
  onSelect,
}: FolderTileProps) {
  const dragId = `drag:folder:${folder.id}`;
  const dropId = `drop:folder:${folder.id}`;

  const dragData: FolderDragData = {
    kind: "folder",
    item: folder,
    container,
    pageIndex,
  };

  const dropData: FolderDropData = {
    kind: "folder",
    folderId: folder.id,
    container,
    pageIndex,
    locked,
  };

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: dragId,
    data: dragData,
    disabled: locked || isOverlay,
  });

  const {
    setNodeRef: setDropRef,
    isOver,
    active,
  } = useDroppable({
    id: dropId,
    data: dropData,
    disabled: locked || isOverlay,
  });

  const setCombinedRef = (node: HTMLDivElement | null) => {
    setDragRef(node);
    setDropRef(node);
  };

  const isSelfDrag = active?.id === dragId;
  const activeKind = (active?.data.current as { kind?: string } | undefined)?.kind;
  const showDropHalo =
    isOver && !isSelfDrag && (activeKind === "app" || activeKind === "folder-app" || activeKind === "folder");

  const folderCols = Math.max(1, metrics.folderCols);
  const folderRows = Math.max(1, metrics.folderRows);
  const previewApps = folder.apps.slice(0, folderCols * folderRows);
  const hasMissingChild = missingIds ? folder.apps.some((app) => missingIds.has(app.id)) : false;

  return (
    <div
      ref={isOverlay ? undefined : setCombinedRef}
      data-dnd-item="true"
      data-selectable-id={isOverlay ? undefined : folder.id}
      data-selectable-locked={locked ? "true" : "false"}
      data-folder-id={folder.id}
      title={`${folder.displayName} (${folder.apps.length} ${folder.apps.length === 1 ? "app" : "apps"})${locked ? " · Locked" : ""}`}
      onClick={
        isOverlay
          ? undefined
          : (event) => {
              event.stopPropagation();
              if (event.metaKey || event.ctrlKey || event.shiftKey) {
                onSelect?.(folder.id, event);
              } else {
                onOpen(folder.id);
              }
            }
      }
      {...(isOverlay ? {} : attributes)}
      {...(isOverlay ? {} : listeners)}
      className={[
        "group relative flex w-full flex-col items-center rounded-2xl px-1 py-1 outline-none transition-[transform,opacity,background-color,box-shadow] duration-150",
        locked ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
        isDragging ? "opacity-25" : "",
        isOverlay ? "scale-105 cursor-grabbing drop-shadow-[0_14px_28px_rgba(0,0,0,0.55)]" : "",
        selected
          ? "bg-sky-400/20 ring-2 ring-sky-400/90"
          : overflowed
            ? "bg-rose-500/15 ring-1 ring-rose-400/60"
            : "hover:bg-white/10",
        showDropHalo
          ? "scale-105 bg-white/20 ring-2 ring-sky-300 shadow-[0_0_24px_rgba(56,189,248,0.45)]"
          : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="relative">
        <div
          style={{
            gridTemplateColumns: `repeat(${folderCols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${folderRows}, minmax(0, 1fr))`,
          }}
          className={[
            "grid h-[54px] w-[54px] gap-[2.5px] rounded-[13px] border border-white/25 bg-white/22 p-[5px] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_4px_12px_rgba(0,0,0,0.35)] backdrop-blur-xl transition-transform duration-150",
            showDropHalo ? "scale-105 border-sky-200/80 bg-white/30" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {previewApps.map((app) => (
            <AppIconGraphic
              key={app.id}
              item={app}
              udid={udid}
              client={client}
              metadata={metadata[app.id]}
              iconRevision={iconRevision}
              className="h-full w-full rounded-[3.5px] shadow-none ring-0"
              monogramClassName="text-[6px] leading-none"
            />
          ))}
        </div>

        <span
          className="pointer-events-none absolute -right-1.5 -top-1.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full border border-white/25 bg-neutral-950/85 px-1 text-[9px] font-semibold tabular-nums text-white shadow"
          aria-label={`${folder.apps.length} items`}
        >
          {folder.apps.length}
        </span>

        {hasMissingChild && (
          <span
            className="pointer-events-none absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 rounded-full border border-neutral-950 bg-amber-400 shadow"
            title="Contains apps not currently installed on this iPhone"
          />
        )}
      </div>

      {!hideLabel && (
        <span className="mt-1 w-full truncate text-center text-[11px] font-medium leading-[14px] text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.85)]">
          {folder.displayName}
        </span>
      )}
    </div>
  );
}
