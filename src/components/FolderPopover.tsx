import { useDroppable } from "@dnd-kit/core";
import {
  ArrowDownAZ,
  ChevronLeft,
  ChevronRight,
  FolderMinus,
  GitMerge,
  Lock,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BridgeClient } from "../lib/bridgeClient";
import type { EditorAction } from "../state/editorReducer";
import type { AppMetadata, DeviceMetrics, FolderItem } from "../state/types";
import { AppTile } from "./AppTile";

export interface FolderMergeTarget {
  id: string;
  displayName: string;
  locationLabel: string;
  count: number;
}

export interface FolderPopoverProps {
  folder: FolderItem;
  locked: boolean;
  metrics: DeviceMetrics;
  parentLabel: string;
  otherUnlockedFolders: FolderMergeTarget[];
  udid: string;
  client: BridgeClient;
  metadata: Record<string, AppMetadata>;
  iconRevision?: number;
  selectedIds: ReadonlySet<string>;
  missingIds: ReadonlySet<string>;
  activeDragKind?: string;
  onClose: () => void;
  onSelectItem: (id: string, event: React.MouseEvent) => void;
  dispatch: React.Dispatch<EditorAction>;
}

interface EmptyFolderSlotProps {
  folderId: string;
  slotIndex: number;
  locked: boolean;
}

function EmptyFolderSlot({ folderId, slotIndex, locked }: EmptyFolderSlotProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `drop:folder-slot:${folderId}:${slotIndex}`,
    data: {
      kind: "folder-slot",
      folderId,
      slotIndex,
      locked,
    },
    disabled: locked,
  });

  return (
    <div
      ref={setNodeRef}
      className={[
        "h-[78px] w-full rounded-2xl border border-dashed transition-colors",
        isOver
          ? "border-sky-300/90 bg-sky-400/20"
          : "border-white/10 bg-white/[0.03]",
      ].join(" ")}
    />
  );
}

export function FolderPopover({
  folder,
  locked,
  metrics,
  parentLabel,
  otherUnlockedFolders,
  udid,
  client,
  metadata,
  iconRevision,
  selectedIds,
  missingIds,
  activeDragKind,
  onClose,
  onSelectItem,
  dispatch,
}: FolderPopoverProps) {
  const cols = Math.max(1, metrics.folderCols || 3);
  const rows = Math.max(1, metrics.folderRows || 3);
  const perPage = cols * rows;
  const pageCount = Math.max(1, Math.ceil(folder.apps.length / perPage));

  const [subPage, setSubPage] = useState(0);
  const [titleDraft, setTitleDraft] = useState(folder.displayName);
  const [mergeOpen, setMergeOpen] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const mergeMenuRef = useRef<HTMLDivElement | null>(null);
  const skipCommitRef = useRef(false);

  const clampedSubPage = Math.min(subPage, pageCount - 1);

  useEffect(() => {
    setTitleDraft(folder.displayName);
  }, [folder.id, folder.displayName]);

  useEffect(() => {
    if (subPage > pageCount - 1) {
      setSubPage(Math.max(0, pageCount - 1));
    }
  }, [subPage, pageCount]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (
          event.target === titleInputRef.current ||
          document.activeElement === titleInputRef.current
        ) {
          return;
        }
        if (mergeOpen) {
          setMergeOpen(false);
        } else {
          onClose();
        }
        return;
      }
      if (document.activeElement === titleInputRef.current) return;
      if (event.key === "ArrowLeft" && clampedSubPage > 0) {
        setSubPage(clampedSubPage - 1);
      } else if (event.key === "ArrowRight" && clampedSubPage < pageCount - 1) {
        setSubPage(clampedSubPage + 1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clampedSubPage, pageCount, mergeOpen, onClose]);

  useEffect(() => {
    if (!mergeOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (mergeMenuRef.current && !mergeMenuRef.current.contains(event.target as Node)) {
        setMergeOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    return () => window.removeEventListener("mousedown", handleClickOutside);
  }, [mergeOpen]);

  const { setNodeRef: setBackdropDropRef, isOver: isOverBackdrop } = useDroppable({
    id: `drop:folder-out:${folder.id}`,
    data: {
      kind: "folder-out",
      folderId: folder.id,
      locked,
    },
    disabled: locked,
  });

  const { setNodeRef: setPanelDropRef } = useDroppable({
    id: `drop:folder-panel:${folder.id}`,
    data: {
      kind: "folder-panel",
      folderId: folder.id,
      locked,
    },
    disabled: locked,
  });

  const pageApps = useMemo(() => {
    const start = clampedSubPage * perPage;
    return folder.apps.slice(start, start + perPage);
  }, [folder.apps, clampedSubPage, perPage]);

  const emptyCount = Math.max(0, perPage - pageApps.length);
  const startOffset = clampedSubPage * perPage;
  const isDraggingOut = activeDragKind === "folder-app" && !locked;

  const commitTitle = () => {
    if (skipCommitRef.current) {
      skipCommitRef.current = false;
      setTitleDraft(folder.displayName);
      return;
    }
    if (locked) {
      setTitleDraft(folder.displayName);
      return;
    }
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(folder.displayName);
      return;
    }
    if (trimmed !== folder.displayName) {
      dispatch({ type: "RENAME_FOLDER", folderId: folder.id, name: trimmed });
    }
  };

  return (
    <div
      ref={setBackdropDropRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Folder ${folder.displayName}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className={[
        "fixed inset-0 z-40 flex items-center justify-center p-6 transition-colors duration-150",
        isDraggingOut && isOverBackdrop
          ? "bg-sky-950/55 backdrop-blur-sm"
          : "bg-black/45 backdrop-blur-[6px]",
      ].join(" ")}
    >
      {isDraggingOut && (
        <div
          className={[
            "pointer-events-none fixed left-1/2 top-20 -translate-x-1/2 rounded-full border px-4 py-1.5 text-xs font-medium shadow-xl backdrop-blur-xl transition-all",
            isOverBackdrop
              ? "scale-105 border-sky-300/80 bg-sky-500/30 text-sky-100"
              : "border-white/20 bg-neutral-900/75 text-neutral-200",
          ].join(" ")}
        >
          {isOverBackdrop
            ? `Release to move out to ${parentLabel}`
            : `Drag outside folder to move to ${parentLabel}`}
        </div>
      )}

      <div
        ref={setPanelDropRef}
        data-folder-popover="true"
        className="relative flex w-full max-w-[390px] flex-col rounded-[32px] border border-white/20 bg-neutral-900/75 p-5 shadow-[0_28px_80px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.2)] backdrop-blur-2xl"
      >
        {/* Header */}
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2">
              <input
                ref={titleInputRef}
                type="text"
                aria-label="Folder name"
                value={titleDraft}
                disabled={locked}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={commitTitle}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    skipCommitRef.current = false;
                    event.currentTarget.blur();
                  } else if (event.key === "Escape") {
                    event.stopPropagation();
                    skipCommitRef.current = true;
                    setTitleDraft(folder.displayName);
                    event.currentTarget.blur();
                  }
                }}
                className="w-full min-w-0 rounded-xl border border-transparent bg-transparent px-2 py-1 text-lg font-semibold tracking-tight text-white outline-none transition-colors hover:border-white/15 hover:bg-white/5 focus:border-sky-400/70 focus:bg-white/10 disabled:cursor-not-allowed disabled:opacity-75 disabled:hover:border-transparent disabled:hover:bg-transparent"
              />
            </div>
            <div className="flex items-center gap-2 px-2 text-[11px] text-neutral-400">
              <span>{parentLabel}</span>
              <span>·</span>
              <span className="tabular-nums">
                {folder.apps.length} {folder.apps.length === 1 ? "app" : "apps"}
              </span>
              {locked && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  <Lock className="h-2.5 w-2.5" />
                  Locked
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close folder"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/10 text-neutral-200 transition-colors hover:bg-white/20 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Paginated 3x3 grid */}
        <div className="relative rounded-[24px] border border-white/15 bg-white/[0.08] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
          {pageCount > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous folder page"
                disabled={clampedSubPage === 0}
                onClick={() => setSubPage((p) => Math.max(0, p - 1))}
                className="absolute -left-3.5 top-1/2 z-10 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-neutral-900/90 text-white shadow-lg transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Next folder page"
                disabled={clampedSubPage >= pageCount - 1}
                onClick={() => setSubPage((p) => Math.min(pageCount - 1, p + 1))}
                className="absolute -right-3.5 top-1/2 z-10 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-neutral-900/90 text-white shadow-lg transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </>
          )}

          <div
            className="grid gap-3"
            style={{
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            }}
          >
            {pageApps.map((app, i) => (
              <AppTile
                key={app.id}
                item={app}
                udid={udid}
                client={client}
                metadata={metadata[app.id]}
                iconRevision={iconRevision}
                selected={selectedIds.has(app.id)}
                missing={missingIds.has(app.id)}
                locked={locked}
                container="folder"
                folderId={folder.id}
                slotIndex={startOffset + i}
                onSelect={onSelectItem}
              />
            ))}
            {Array.from({ length: emptyCount }).map((_, i) => (
              <EmptyFolderSlot
                key={`empty-${startOffset + pageApps.length + i}`}
                folderId={folder.id}
                slotIndex={startOffset + pageApps.length + i}
                locked={locked}
              />
            ))}
          </div>

          {pageCount > 1 && (
            <div className="mt-3 flex items-center justify-center gap-1.5">
              {Array.from({ length: pageCount }).map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-label={`Folder page ${idx + 1}`}
                  aria-current={idx === clampedSubPage ? "page" : undefined}
                  onClick={() => setSubPage(idx)}
                  className={[
                    "h-2 rounded-full transition-all",
                    idx === clampedSubPage
                      ? "w-4 bg-white"
                      : "w-2 bg-white/35 hover:bg-white/60",
                  ].join(" ")}
                />
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={locked || folder.apps.length < 2}
              onClick={() => dispatch({ type: "SORT_FOLDER_AZ", folderId: folder.id })}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-neutral-100 transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowDownAZ className="h-3.5 w-3.5" />
              Sort A–Z
            </button>

            <div className="relative" ref={mergeMenuRef}>
              <button
                type="button"
                disabled={locked || otherUnlockedFolders.length === 0}
                onClick={() => setMergeOpen((open) => !open)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-neutral-100 transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <GitMerge className="h-3.5 w-3.5" />
                Merge into…
              </button>

              {mergeOpen && (
                <div className="absolute bottom-full left-0 z-20 mb-2 max-h-56 w-56 overflow-y-auto rounded-2xl border border-white/15 bg-neutral-900/95 p-1.5 shadow-2xl backdrop-blur-2xl">
                  {otherUnlockedFolders.map((target) => (
                    <button
                      key={target.id}
                      type="button"
                      onClick={() => {
                        setMergeOpen(false);
                        dispatch({
                          type: "MERGE_FOLDERS",
                          sourceFolderId: folder.id,
                          targetFolderId: target.id,
                        });
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs text-neutral-100 transition hover:bg-white/15"
                    >
                      <span className="truncate font-medium">{target.displayName}</span>
                      <span className="shrink-0 text-[10px] text-neutral-400">
                        {target.locationLabel} · {target.count}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={locked}
            onClick={() => dispatch({ type: "DISSOLVE_FOLDER", folderId: folder.id })}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/25 bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FolderMinus className="h-3.5 w-3.5" />
            Dissolve folder
          </button>
        </div>
      </div>
    </div>
  );
}
