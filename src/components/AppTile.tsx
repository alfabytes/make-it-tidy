import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useEffect, useState } from "react";
import type { BridgeClient } from "../lib/bridgeClient";
import type { AppItem, AppMetadata } from "../state/types";

export interface AppDragData {
  kind: "app" | "folder-app";
  item: AppItem;
  container: "page" | "dock" | "folder";
  pageIndex?: number;
  folderId?: string;
}

export interface AppDropData {
  kind: "app" | "folder-slot";
  itemId: string;
  container: "page" | "dock" | "folder";
  pageIndex?: number;
  folderId?: string;
  slotIndex?: number;
  locked: boolean;
}

const FALLBACK_GRADIENTS = [
  "linear-gradient(145deg, #3b82f6 0%, #1d4ed8 100%)",
  "linear-gradient(145deg, #8b5cf6 0%, #5b21b6 100%)",
  "linear-gradient(145deg, #10b981 0%, #047857 100%)",
  "linear-gradient(145deg, #f59e0b 0%, #b45309 100%)",
  "linear-gradient(145deg, #ef4444 0%, #b91c1c 100%)",
  "linear-gradient(145deg, #06b6d4 0%, #0e7490 100%)",
  "linear-gradient(145deg, #ec4899 0%, #be185d 100%)",
  "linear-gradient(145deg, #64748b 0%, #334155 100%)",
];

export function monogramFromName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return "?";
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

export function fallbackGradientForItem(id: string, hexColor?: string): string {
  if (hexColor && /^#[0-9a-fA-F]{6}$/.test(hexColor)) {
    return `linear-gradient(145deg, ${hexColor} 0%, color-mix(in srgb, ${hexColor} 65%, #09090b) 100%)`;
  }
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length];
}

export interface AppIconGraphicProps {
  item: AppItem;
  udid: string;
  client: BridgeClient;
  metadata?: AppMetadata;
  iconRevision?: number;
  className?: string;
  monogramClassName?: string;
}

export function iconVersionForItem(
  item: AppItem,
  iconRevision?: number,
): string | number | undefined {
  if (item.iconModDate) {
    return iconRevision !== undefined ? `${item.iconModDate}-${iconRevision}` : item.iconModDate;
  }
  return iconRevision;
}

export function AppIconGraphic({
  item,
  udid,
  client,
  metadata,
  iconRevision,
  className = "h-[54px] w-[54px] rounded-[13px]",
  monogramClassName = "text-sm",
}: AppIconGraphicProps) {
  const src = client.iconUrl(udid, item.id, iconVersionForItem(item, iconRevision));
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  if (imgFailed) {
    return (
      <div
        role="img"
        aria-label={item.displayName}
        className={`flex shrink-0 select-none items-center justify-center font-semibold tracking-tight text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_8px_rgba(0,0,0,0.35)] ${className} ${monogramClassName}`}
        style={{ background: fallbackGradientForItem(item.id, metadata?.color.hexColor) }}
      >
        {monogramFromName(item.displayName)}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={item.displayName}
      draggable={false}
      loading="lazy"
      onError={() => setImgFailed(true)}
      className={`shrink-0 select-none object-cover shadow-[0_2px_8px_rgba(0,0,0,0.38)] ring-1 ring-white/10 ${className}`}
    />
  );
}

export interface AppTileProps {
  item: AppItem;
  udid: string;
  client: BridgeClient;
  metadata?: AppMetadata;
  iconRevision?: number;
  selected?: boolean;
  missing?: boolean;
  overflowed?: boolean;
  locked?: boolean;
  container: "page" | "dock" | "folder";
  pageIndex?: number;
  folderId?: string;
  slotIndex?: number;
  hideLabel?: boolean;
  isOverlay?: boolean;
  onSelect?: (id: string, event: React.MouseEvent) => void;
}

export function AppTile({
  item,
  udid,
  client,
  metadata,
  iconRevision,
  selected = false,
  missing = false,
  overflowed = false,
  locked = false,
  container,
  pageIndex,
  folderId,
  slotIndex,
  hideLabel = false,
  isOverlay = false,
  onSelect,
}: AppTileProps) {
  const dragId = container === "folder" ? `drag:folder-app:${item.id}` : `drag:app:${item.id}`;
  const dropId =
    container === "folder" && folderId !== undefined && slotIndex !== undefined
      ? `drop:folder-slot:${folderId}:${slotIndex}`
      : `drop:app:${item.id}`;

  const dragData: AppDragData = {
    kind: container === "folder" ? "folder-app" : "app",
    item,
    container,
    pageIndex,
    folderId,
  };

  const dropData: AppDropData = {
    kind: container === "folder" ? "folder-slot" : "app",
    itemId: item.id,
    container,
    pageIndex,
    folderId,
    slotIndex,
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

  const activeKind = (active?.data.current as { kind?: string } | undefined)?.kind;
  const isSelfDrag = active?.id === dragId;
  const showFolderCreateHalo =
    isOver &&
    !isSelfDrag &&
    container !== "folder" &&
    (activeKind === "app" || activeKind === "folder-app");
  const showReorderHalo =
    isOver && !isSelfDrag && (container === "folder" || activeKind === "folder");

  const accentHex = metadata?.color.hexColor;
  const tooltipParts = [item.displayName];
  if (metadata?.category) tooltipParts.push(metadata.category);
  if (metadata?.color.bucket) tooltipParts.push(metadata.color.bucket);
  if (item.isWebClip) tooltipParts.push("Web Clip");
  if (missing) tooltipParts.push("Uninstalled on device");
  if (locked) tooltipParts.push("Locked");

  return (
    <div
      ref={isOverlay ? undefined : setCombinedRef}
      data-dnd-item="true"
      data-selectable-id={isOverlay ? undefined : item.id}
      data-selectable-locked={locked ? "true" : "false"}
      data-app-id={item.id}
      title={tooltipParts.join(" · ")}
      onClick={
        isOverlay
          ? undefined
          : (event) => {
              event.stopPropagation();
              onSelect?.(item.id, event);
            }
      }
      {...(isOverlay ? {} : attributes)}
      {...(isOverlay ? {} : listeners)}
      className={[
        "group relative flex w-full flex-col items-center rounded-2xl px-1 py-1 outline-none transition-[transform,opacity,background-color,box-shadow] duration-150",
        locked ? "cursor-default" : "cursor-grab active:cursor-grabbing",
        isDragging ? "opacity-25" : "",
        isOverlay ? "scale-105 cursor-grabbing drop-shadow-[0_14px_28px_rgba(0,0,0,0.55)]" : "",
        selected
          ? "bg-sky-400/20 ring-2 ring-sky-400/90 shadow-[0_0_0_1px_rgba(14,165,233,0.35)]"
          : overflowed
            ? "bg-rose-500/15 ring-1 ring-rose-400/60"
            : "hover:bg-white/10",
        showFolderCreateHalo
          ? "scale-105 bg-white/25 ring-2 ring-sky-300 shadow-[0_0_24px_rgba(56,189,248,0.45)]"
          : "",
        showReorderHalo ? "ring-2 ring-white/75 bg-white/15" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="relative">
        <AppIconGraphic
          item={item}
          udid={udid}
          client={client}
          metadata={metadata}
          iconRevision={iconRevision}
          className={[
            "h-[54px] w-[54px] rounded-[13px] transition-transform duration-150",
            showFolderCreateHalo ? "scale-90 ring-2 ring-white/60" : "",
            missing ? "opacity-65 grayscale-[35%]" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        />

        {showFolderCreateHalo && (
          <div className="pointer-events-none absolute -inset-1 rounded-[16px] border border-dashed border-sky-200/90 bg-white/15 backdrop-blur-sm" />
        )}

        {selected && accentHex && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border border-neutral-950 shadow-sm"
            style={{ backgroundColor: accentHex }}
          />
        )}

        {missing && (
          <span
            className="pointer-events-none absolute -right-1.5 -top-1.5 rounded-full border border-amber-300/60 bg-amber-950/95 px-1.5 py-[1px] text-[8px] font-semibold uppercase tracking-wide text-amber-200 shadow"
            title="Not currently installed on this iPhone"
          >
            Uninstalled
          </span>
        )}
      </div>

      {!hideLabel && (
        <span className="mt-1 w-full truncate text-center text-[11px] font-medium leading-[14px] text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.85)]">
          {item.displayName}
        </span>
      )}
    </div>
  );
}
