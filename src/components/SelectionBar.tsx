import { FolderInput, FolderPlus, Layers, Lock, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EditorAction } from "../state/editorReducer";
import type { LayoutModel } from "../state/types";

export interface SelectionBarProps {
  selectedIds: string[];
  layout: LayoutModel;
  dispatch: React.Dispatch<EditorAction>;
}

interface FolderChoice {
  id: string;
  displayName: string;
  locationLabel: string;
  count: number;
  locked: boolean;
}

export function SelectionBar({ selectedIds, layout, dispatch }: SelectionBarProps) {
  const [openMenu, setOpenMenu] = useState<"page" | "folder" | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (event: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [openMenu]);

  const analysis = useMemo(() => {
    const selectedSet = new Set(selectedIds);
    let selectedAppCount = 0;
    let hasLocked = false;
    const folders: FolderChoice[] = [];

    const scan = (items: LayoutModel["dock"], locationLabel: string, locked: boolean) => {
      for (const item of items) {
        if (selectedSet.has(item.id)) {
          if (locked) hasLocked = true;
          if (item.type === "app") selectedAppCount += 1;
        }
        if (item.type === "folder") {
          folders.push({
            id: item.id,
            displayName: item.displayName,
            locationLabel,
            count: item.apps.length,
            locked,
          });
          for (const app of item.apps) {
            if (selectedSet.has(app.id)) {
              if (locked) hasLocked = true;
              selectedAppCount += 1;
            }
          }
        }
      }
    };

    scan(layout.dock, "Dock", layout.dockLocked);
    for (const page of layout.pages) {
      scan(page.items, `Page ${page.index}`, page.locked);
    }

    return {
      selectedAppCount,
      hasLocked,
      unlockedFolders: folders.filter((f) => !f.locked),
    };
  }, [selectedIds, layout]);

  if (selectedIds.length === 0) {
    return null;
  }

  const canNewFolder = analysis.selectedAppCount >= 2 && !analysis.hasLocked;
  const canMoveToFolder =
    analysis.selectedAppCount >= 1 && !analysis.hasLocked && analysis.unlockedFolders.length > 0;
  const canMoveToPage = !analysis.hasLocked;

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="Selection actions"
      className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border border-white/15 bg-neutral-900/90 px-3.5 py-2 shadow-[0_18px_50px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-2xl"
    >
      <div className="flex items-center gap-2 pr-1">
        <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-sky-500/25 px-1.5 text-[11px] font-semibold tabular-nums text-sky-200 ring-1 ring-sky-400/40">
          {selectedIds.length}
        </span>
        <span className="text-xs font-medium text-neutral-200">selected</span>
        {analysis.hasLocked && (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200"
            title="Unlock the parent page or Dock before moving selected items"
          >
            <Lock className="h-2.5 w-2.5" />
            Locked
          </span>
        )}
      </div>

      <div className="h-4 w-px bg-white/10" />

      <button
        type="button"
        disabled={!canNewFolder}
        onClick={() => {
          setOpenMenu(null);
          dispatch({ type: "GROUP_SELECTION_INTO_FOLDER" });
        }}
        title={
          analysis.hasLocked
            ? "Selection contains locked items"
            : analysis.selectedAppCount < 2
              ? "Select at least 2 apps to create a folder"
              : "Group selected apps into a new folder"
        }
        className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <FolderPlus className="h-3.5 w-3.5 text-sky-300" />
        New Folder
      </button>

      <div className="relative">
        <button
          type="button"
          disabled={!canMoveToPage}
          onClick={() => setOpenMenu((m) => (m === "page" ? null : "page"))}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Layers className="h-3.5 w-3.5 text-neutral-300" />
          Move to Page…
        </button>

        {openMenu === "page" && (
          <div className="absolute bottom-full left-0 z-30 mb-2 max-h-60 w-44 overflow-y-auto rounded-2xl border border-white/15 bg-neutral-900/95 p-1.5 shadow-2xl backdrop-blur-2xl">
            {layout.pages.map((page) => (
              <button
                key={page.index}
                type="button"
                disabled={page.locked}
                onClick={() => {
                  setOpenMenu(null);
                  dispatch({ type: "MOVE_SELECTION_TO_PAGE", pageIndex: page.index });
                }}
                className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs text-neutral-100 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span className="font-medium">Page {page.index}</span>
                {page.locked ? (
                  <Lock className="h-3 w-3 text-amber-300" />
                ) : (
                  <span className="text-[10px] tabular-nums text-neutral-400">
                    {page.items.length}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="relative">
        <button
          type="button"
          disabled={!canMoveToFolder}
          onClick={() => setOpenMenu((m) => (m === "folder" ? null : "folder"))}
          title={
            analysis.unlockedFolders.length === 0
              ? "No unlocked folders available"
              : "Move selected apps into an existing folder"
          }
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <FolderInput className="h-3.5 w-3.5 text-neutral-300" />
          Move to Folder…
        </button>

        {openMenu === "folder" && (
          <div className="absolute bottom-full left-0 z-30 mb-2 max-h-60 w-56 overflow-y-auto rounded-2xl border border-white/15 bg-neutral-900/95 p-1.5 shadow-2xl backdrop-blur-2xl">
            {analysis.unlockedFolders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  dispatch({ type: "MOVE_SELECTION_TO_FOLDER", folderId: folder.id });
                }}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs text-neutral-100 transition hover:bg-white/15"
              >
                <span className="truncate font-medium">{folder.displayName}</span>
                <span className="shrink-0 text-[10px] text-neutral-400">
                  {folder.locationLabel} · {folder.count}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="h-4 w-px bg-white/10" />

      <button
        type="button"
        onClick={() => {
          setOpenMenu(null);
          dispatch({ type: "SET_SELECTION", ids: [] });
        }}
        className="inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-medium text-neutral-300 transition hover:bg-white/10 hover:text-white"
      >
        <X className="h-3.5 w-3.5" />
        Clear Selection
      </button>
    </div>
  );
}
