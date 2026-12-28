import {
  canRemovePage,
  canReorderPage,
  layoutsStructurallyEqual,
  pageCapacity,
} from "./diff";
import type { AppItem, FolderItem, LayoutModel, PageItem, PageModel } from "./types";

export const MAX_UNDO_STACK = 100;

export interface EditorState {
  liveLayout: LayoutModel | null;
  draft: LayoutModel | null;
  undoStack: LayoutModel[];
  redoStack: LayoutModel[];
  selectedIds: string[];
  openFolderId: string | null;
  previewingBackupId: string | null;
  missingBackupIds: string[];
}

export type MoveTarget =
  | { kind: "dock"; index?: number }
  | { kind: "page"; pageIndex: number; index?: number }
  | { kind: "folder"; folderId: string; index?: number };

export type EditorAction =
  | { type: "LOAD_LIVE"; layout: LayoutModel }
  | {
      type: "APPLY_DRAFT_SNAPSHOT";
      layout: LayoutModel;
      previewingBackupId?: string | null;
      missingBackupIds?: string[];
    }
  | { type: "TOGGLE_DOCK_LOCK" }
  | { type: "TOGGLE_PAGE_LOCK"; pageIndex: number }
  | { type: "SET_WIDGET_SLOTS"; pageIndex: number; slots: number }
  | { type: "MOVE_ITEM"; itemId: string; target: MoveTarget }
  | {
      type: "CREATE_FOLDER_FROM_DROP";
      sourceId: string;
      targetId: string;
      name?: string;
      folderId?: string;
    }
  | {
      type: "GROUP_SELECTION_INTO_FOLDER";
      name?: string;
      folderId?: string;
      targetPageIndex?: number;
    }
  | { type: "MOVE_SELECTION_TO_PAGE"; pageIndex: number }
  | { type: "MOVE_SELECTION_TO_FOLDER"; folderId: string }
  | { type: "RENAME_FOLDER"; folderId: string; name: string }
  | { type: "SORT_FOLDER_AZ"; folderId: string }
  | { type: "MERGE_FOLDERS"; sourceFolderId: string; targetFolderId: string }
  | { type: "DISSOLVE_FOLDER"; folderId: string }
  | { type: "ADD_EMPTY_PAGE" }
  | { type: "REORDER_PAGE"; pageIndex: number; dir: -1 | 1 }
  | { type: "REMOVE_EMPTY_PAGE"; pageIndex: number }
  | { type: "SPILL_OVERFLOW"; pageIndex: number }
  | { type: "SET_SELECTION"; ids: string[] }
  | { type: "OPEN_FOLDER"; folderId: string | null }
  | { type: "UNDO" }
  | { type: "REDO" }
  | { type: "RESET_TO_LIVE" };

export const initialEditorState: EditorState = {
  liveLayout: null,
  draft: null,
  undoStack: [],
  redoStack: [],
  selectedIds: [],
  openFolderId: null,
  previewingBackupId: null,
  missingBackupIds: [],
};

function clonePageItem(item: PageItem): PageItem {
  if (item.type === "app") {
    return { ...item };
  }
  return {
    ...item,
    apps: item.apps.map((app) => ({ ...app })),
  };
}

function cloneLayout(layout: LayoutModel): LayoutModel {
  return {
    metrics: { ...layout.metrics },
    dock: layout.dock.map(clonePageItem),
    dockLocked: layout.dockLocked,
    pages: layout.pages.map((page) => ({
      ...page,
      items: page.items.map(clonePageItem),
    })),
  };
}

function collectAllIds(layout: LayoutModel): { allIds: Set<string>; folderIds: Set<string> } {
  const allIds = new Set<string>();
  const folderIds = new Set<string>();
  const scan = (items: PageItem[]) => {
    for (const item of items) {
      allIds.add(item.id);
      if (item.type === "folder") {
        folderIds.add(item.id);
        for (const app of item.apps) {
          allIds.add(app.id);
        }
      }
    }
  };
  scan(layout.dock);
  for (const page of layout.pages) {
    scan(page.items);
  }
  return { allIds, folderIds };
}

function generateFolderId(layout: LayoutModel, preferred?: string): string {
  const { allIds } = collectAllIds(layout);
  if (preferred && preferred.trim().length > 0 && !allIds.has(preferred)) {
    return preferred;
  }
  let counter = 1;
  while (allIds.has(`folder-${counter}`)) {
    counter += 1;
  }
  return `folder-${counter}`;
}

function dedupeIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function pruneSelectionAndFolder(
  layout: LayoutModel,
  selectedIds: string[],
  openFolderId: string | null,
): { selectedIds: string[]; openFolderId: string | null } {
  const { allIds, folderIds } = collectAllIds(layout);
  return {
    selectedIds: selectedIds.filter((id) => allIds.has(id)),
    openFolderId: openFolderId !== null && folderIds.has(openFolderId) ? openFolderId : null,
  };
}

function collectAppIds(layout: LayoutModel): Set<string> {
  const appIds = new Set<string>();
  const scan = (items: PageItem[]) => {
    for (const item of items) {
      if (item.type === "app") {
        appIds.add(item.id);
      } else {
        for (const app of item.apps) {
          appIds.add(app.id);
        }
      }
    }
  };
  scan(layout.dock);
  for (const page of layout.pages) {
    scan(page.items);
  }
  return appIds;
}

function computeMissingBackupIds(draft: LayoutModel, liveLayout: LayoutModel | null): string[] {
  if (!liveLayout) return [];
  const liveAppIds = collectAppIds(liveLayout);
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const id of collectAppIds(draft)) {
    if (!liveAppIds.has(id) && !seen.has(id)) {
      seen.add(id);
      missing.push(id);
    }
  }
  return missing;
}

function commitDraft(
  state: EditorState,
  nextDraft: LayoutModel,
  overrides?: { selectedIds?: string[]; openFolderId?: string | null },
): EditorState {
  if (!state.draft) return state;
  const pruned = pruneSelectionAndFolder(
    nextDraft,
    overrides?.selectedIds ?? state.selectedIds,
    overrides?.openFolderId !== undefined ? overrides.openFolderId : state.openFolderId,
  );
  const nextAppIds = state.missingBackupIds.length > 0 ? collectAppIds(nextDraft) : null;
  const nextMissing = nextAppIds
    ? state.missingBackupIds.filter((id) => nextAppIds.has(id))
    : state.missingBackupIds;
  const nextUndo = [...state.undoStack.slice(-(MAX_UNDO_STACK - 1)), state.draft];
  return {
    ...state,
    draft: nextDraft,
    undoStack: nextUndo,
    redoStack: [],
    selectedIds: pruned.selectedIds,
    openFolderId: pruned.openFolderId,
    previewingBackupId: null,
    missingBackupIds: nextMissing,
  };
}

type ItemLocation =
  | {
      kind: "top";
      container: "dock" | "page";
      pageArrayIndex: number;
      index: number;
      item: PageItem;
      locked: boolean;
    }
  | {
      kind: "inFolder";
      container: "dock" | "page";
      pageArrayIndex: number;
      folderIndex: number;
      folderId: string;
      appIndex: number;
      item: AppItem;
      locked: boolean;
    };

function getContainerList(
  layout: LayoutModel,
  container: "dock" | "page",
  pageArrayIndex: number,
): PageItem[] {
  return container === "dock" ? layout.dock : layout.pages[pageArrayIndex].items;
}

function isSameTopContainer(
  loc: ItemLocation,
  container: "dock" | "page",
  pageArrayIndex: number,
): boolean {
  return loc.container === container && (container === "dock" || loc.pageArrayIndex === pageArrayIndex);
}

function findItemLocation(layout: LayoutModel, itemId: string): ItemLocation | null {
  for (let i = 0; i < layout.dock.length; i += 1) {
    const item = layout.dock[i];
    if (item.id === itemId) {
      return {
        kind: "top",
        container: "dock",
        pageArrayIndex: -1,
        index: i,
        item,
        locked: layout.dockLocked,
      };
    }
    if (item.type === "folder") {
      for (let j = 0; j < item.apps.length; j += 1) {
        if (item.apps[j].id === itemId) {
          return {
            kind: "inFolder",
            container: "dock",
            pageArrayIndex: -1,
            folderIndex: i,
            folderId: item.id,
            appIndex: j,
            item: item.apps[j],
            locked: layout.dockLocked,
          };
        }
      }
    }
  }

  for (let p = 0; p < layout.pages.length; p += 1) {
    const page = layout.pages[p];
    for (let i = 0; i < page.items.length; i += 1) {
      const item = page.items[i];
      if (item.id === itemId) {
        return {
          kind: "top",
          container: "page",
          pageArrayIndex: p,
          index: i,
          item,
          locked: page.locked,
        };
      }
      if (item.type === "folder") {
        for (let j = 0; j < item.apps.length; j += 1) {
          if (item.apps[j].id === itemId) {
            return {
              kind: "inFolder",
              container: "page",
              pageArrayIndex: p,
              folderIndex: i,
              folderId: item.id,
              appIndex: j,
              item: item.apps[j],
              locked: page.locked,
            };
          }
        }
      }
    }
  }
  return null;
}

interface FolderLocation {
  container: "dock" | "page";
  pageArrayIndex: number;
  index: number;
  folder: FolderItem;
  locked: boolean;
}

function findFolderLocation(layout: LayoutModel, folderId: string): FolderLocation | null {
  for (let i = 0; i < layout.dock.length; i += 1) {
    const item = layout.dock[i];
    if (item.type === "folder" && item.id === folderId) {
      return {
        container: "dock",
        pageArrayIndex: -1,
        index: i,
        folder: item,
        locked: layout.dockLocked,
      };
    }
  }
  for (let p = 0; p < layout.pages.length; p += 1) {
    const page = layout.pages[p];
    for (let i = 0; i < page.items.length; i += 1) {
      const item = page.items[i];
      if (item.type === "folder" && item.id === folderId) {
        return {
          container: "page",
          pageArrayIndex: p,
          index: i,
          folder: item,
          locked: page.locked,
        };
      }
    }
  }
  return null;
}

function removeItemById(layout: LayoutModel, itemId: string): PageItem | null {
  const loc = findItemLocation(layout, itemId);
  if (!loc) return null;
  const list = getContainerList(layout, loc.container, loc.pageArrayIndex);
  if (loc.kind === "top") {
    const [removed] = list.splice(loc.index, 1);
    return removed ?? null;
  }
  const folder = list[loc.folderIndex];
  if (folder.type !== "folder") return null;
  const [removed] = folder.apps.splice(loc.appIndex, 1);
  if (folder.apps.length === 0) {
    list.splice(loc.folderIndex, 1);
  }
  return removed ?? null;
}

function reindexPages(pages: PageModel[]): PageModel[] {
  return pages.map((page, idx) => ({ ...page, index: idx + 1 }));
}

function clampInsertIndex(index: number | undefined, length: number): number {
  if (index === undefined || Number.isNaN(index)) return length;
  return Math.max(0, Math.min(length, Math.trunc(index)));
}

function handleMoveItem(state: EditorState, itemId: string, target: MoveTarget): EditorState {
  if (!state.draft) return state;
  const sourceLoc = findItemLocation(state.draft, itemId);
  if (!sourceLoc || sourceLoc.locked) return state;

  // Validate target existence and lock state before mutating
  if (target.kind === "dock") {
    if (state.draft.dockLocked) return state;
  } else if (target.kind === "page") {
    const targetPage = state.draft.pages.find((p) => p.index === target.pageIndex);
    if (!targetPage || targetPage.locked) return state;
  } else {
    if (sourceLoc.item.type === "folder") return state;
    const targetFolder = findFolderLocation(state.draft, target.folderId);
    if (!targetFolder || targetFolder.locked) return state;
  }

  const next = cloneLayout(state.draft);
  const removed = removeItemById(next, itemId);
  if (!removed) return state;

  if (target.kind === "dock") {
    const pos = clampInsertIndex(target.index, next.dock.length);
    next.dock.splice(pos, 0, removed);
  } else if (target.kind === "page") {
    const targetPage = next.pages.find((p) => p.index === target.pageIndex);
    if (!targetPage) return state;
    const pos = clampInsertIndex(target.index, targetPage.items.length);
    targetPage.items.splice(pos, 0, removed);
  } else {
    if (removed.type !== "app") return state;
    const targetFolder = findFolderLocation(next, target.folderId);
    if (!targetFolder) return state;
    const pos = clampInsertIndex(target.index, targetFolder.folder.apps.length);
    targetFolder.folder.apps.splice(pos, 0, removed);
  }

  if (layoutsStructurallyEqual(state.draft, next)) return state;
  return commitDraft(state, next);
}

function handleCreateFolderFromDrop(
  state: EditorState,
  sourceId: string,
  targetId: string,
  name?: string,
  folderId?: string,
): EditorState {
  if (!state.draft || sourceId === targetId) return state;
  const sourceLoc = findItemLocation(state.draft, sourceId);
  const targetLoc = findItemLocation(state.draft, targetId);
  if (!sourceLoc || !targetLoc) return state;
  if (sourceLoc.locked || targetLoc.locked) return state;
  if (sourceLoc.item.type !== "app" || targetLoc.item.type !== "app") return state;
  // Target must be a loose top-level app so folders are never nested
  if (targetLoc.kind !== "top") return state;

  const next = cloneLayout(state.draft);
  const sourceApp = removeItemById(next, sourceId);
  if (!sourceApp || sourceApp.type !== "app") return state;

  const refreshedTarget = findItemLocation(next, targetId);
  if (!refreshedTarget || refreshedTarget.kind !== "top" || refreshedTarget.item.type !== "app") {
    return state;
  }

  const targetList = getContainerList(next, refreshedTarget.container, refreshedTarget.pageArrayIndex);
  const newFolder: FolderItem = {
    type: "folder",
    id: generateFolderId(state.draft, folderId),
    displayName: name?.trim() || "New Folder",
    apps: [refreshedTarget.item, sourceApp],
  };
  targetList.splice(refreshedTarget.index, 1, newFolder);
  return commitDraft(state, next);
}

function handleGroupSelectionIntoFolder(
  state: EditorState,
  name?: string,
  folderId?: string,
  targetPageIndex?: number,
): EditorState {
  if (!state.draft) return state;
  const uniqueIds = dedupeIds(state.selectedIds);
  const appLocations: Array<ItemLocation & { item: AppItem }> = [];

  for (const id of uniqueIds) {
    const loc = findItemLocation(state.draft, id);
    if (loc && loc.item.type === "app") {
      appLocations.push(loc as ItemLocation & { item: AppItem });
    }
  }
  if (appLocations.length < 2) return state;
  if (appLocations.some((loc) => loc.locked)) return state;

  let targetContainer: "dock" | "page";
  let targetPageArrayIndex: number;
  let anchorTopIndex: number | null = null;

  if (targetPageIndex !== undefined) {
    const idx = state.draft.pages.findIndex((p) => p.index === targetPageIndex);
    if (idx < 0 || state.draft.pages[idx].locked) return state;
    targetContainer = "page";
    targetPageArrayIndex = idx;
  } else {
    const anchor = appLocations[0];
    targetContainer = anchor.container;
    targetPageArrayIndex = anchor.pageArrayIndex;
    anchorTopIndex = anchor.kind === "top" ? anchor.index : anchor.folderIndex;
  }

  const next = cloneLayout(state.draft);
  let removedBeforeAnchor = 0;
  const selectedIdSet = new Set(appLocations.map((loc) => loc.item.id));

  if (anchorTopIndex !== null) {
    const beforeList = getContainerList(state.draft, targetContainer, targetPageArrayIndex);
    for (let i = 0; i < anchorTopIndex; i += 1) {
      const entry = beforeList[i];
      if (entry.type === "app") {
        if (selectedIdSet.has(entry.id)) removedBeforeAnchor += 1;
      } else if (entry.apps.every((app) => selectedIdSet.has(app.id))) {
        removedBeforeAnchor += 1;
      }
    }
  }

  const apps: AppItem[] = [];
  for (const loc of appLocations) {
    const removed = removeItemById(next, loc.item.id);
    if (removed && removed.type === "app") {
      apps.push(removed);
    }
  }
  if (apps.length < 2) return state;

  const newFolder: FolderItem = {
    type: "folder",
    id: generateFolderId(state.draft, folderId),
    displayName: name?.trim() || "New Folder",
    apps,
  };

  const destList = getContainerList(next, targetContainer, targetPageArrayIndex);
  const insertPos =
    anchorTopIndex === null
      ? destList.length
      : Math.max(0, Math.min(destList.length, anchorTopIndex - removedBeforeAnchor));
  destList.splice(insertPos, 0, newFolder);

  return commitDraft(state, next, { selectedIds: [] });
}

function handleMoveSelectionToPage(state: EditorState, pageIndex: number): EditorState {
  if (!state.draft) return state;
  const targetPageIdx = state.draft.pages.findIndex((p) => p.index === pageIndex);
  if (targetPageIdx < 0 || state.draft.pages[targetPageIdx].locked) return state;

  const uniqueIds = dedupeIds(state.selectedIds);
  const selectedSet = new Set(uniqueIds);
  const locations: ItemLocation[] = [];

  for (const id of uniqueIds) {
    const loc = findItemLocation(state.draft, id);
    if (!loc) continue;
    // If an app's enclosing folder is also selected, let the folder carry it
    if (loc.kind === "inFolder" && selectedSet.has(loc.folderId)) continue;
    locations.push(loc);
  }
  if (locations.length === 0) return state;
  if (locations.some((loc) => loc.locked)) return state;

  const allAlreadyOnTarget = locations.every(
    (loc) => loc.kind === "top" && isSameTopContainer(loc, "page", targetPageIdx),
  );
  if (allAlreadyOnTarget) return state;

  const next = cloneLayout(state.draft);
  const extracted: PageItem[] = [];
  for (const loc of locations) {
    const removed = removeItemById(next, loc.item.id);
    if (removed) extracted.push(removed);
  }
  if (extracted.length === 0) return state;

  next.pages[targetPageIdx].items.push(...extracted);
  if (layoutsStructurallyEqual(state.draft, next)) return state;
  return commitDraft(state, next, { selectedIds: [] });
}

function handleMoveSelectionToFolder(state: EditorState, folderId: string): EditorState {
  if (!state.draft) return state;
  const targetFolder = findFolderLocation(state.draft, folderId);
  if (!targetFolder || targetFolder.locked) return state;

  const uniqueIds = dedupeIds(state.selectedIds);
  const appLocations: Array<ItemLocation & { item: AppItem }> = [];
  for (const id of uniqueIds) {
    const loc = findItemLocation(state.draft, id);
    if (!loc || loc.item.type !== "app") continue;
    if (loc.kind === "inFolder" && loc.folderId === folderId) continue;
    appLocations.push(loc as ItemLocation & { item: AppItem });
  }
  if (appLocations.length === 0) return state;
  if (appLocations.some((loc) => loc.locked)) return state;

  const next = cloneLayout(state.draft);
  const apps: AppItem[] = [];
  for (const loc of appLocations) {
    const removed = removeItemById(next, loc.item.id);
    if (removed && removed.type === "app") apps.push(removed);
  }
  if (apps.length === 0) return state;

  const destFolder = findFolderLocation(next, folderId);
  if (!destFolder) return state;
  destFolder.folder.apps.push(...apps);

  if (layoutsStructurallyEqual(state.draft, next)) return state;
  return commitDraft(state, next, { selectedIds: [] });
}

function handleSpillOverflow(state: EditorState, pageIndex: number): EditorState {
  if (!state.draft) return state;
  const idx = state.draft.pages.findIndex((p) => p.index === pageIndex);
  if (idx < 0 || state.draft.pages[idx].locked) return state;

  const slotsPerPage = state.draft.metrics.cols * state.draft.metrics.rows;
  if (slotsPerPage <= 0) return state;

  const sourceCap = pageCapacity(state.draft.pages[idx], state.draft.metrics);
  if (state.draft.pages[idx].items.length <= sourceCap) return state;

  const next = cloneLayout(state.draft);
  const sourcePage = next.pages[idx];
  const excess = sourcePage.items.splice(sourceCap);

  for (let j = idx + 1; j < next.pages.length && excess.length > 0; j += 1) {
    const candidate = next.pages[j];
    if (candidate.locked) continue;
    const free = pageCapacity(candidate, next.metrics) - candidate.items.length;
    if (free <= 0) continue;
    candidate.items.push(...excess.splice(0, free));
  }

  while (excess.length > 0) {
    const chunk = excess.splice(0, slotsPerPage);
    next.pages.push({
      index: next.pages.length + 1,
      items: chunk,
      reservedWidgetSlots: 0,
      locked: false,
      originalWidgetPageIndex: null,
    });
  }

  return commitDraft(state, next);
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "LOAD_LIVE": {
      return {
        liveLayout: cloneLayout(action.layout),
        draft: cloneLayout(action.layout),
        undoStack: [],
        redoStack: [],
        selectedIds: [],
        openFolderId: null,
        previewingBackupId: null,
        missingBackupIds: [],
      };
    }

    case "APPLY_DRAFT_SNAPSHOT": {
      if (!state.draft) return state;
      const nextUndo = [...state.undoStack.slice(-(MAX_UNDO_STACK - 1)), state.draft];
      return {
        ...state,
        draft: cloneLayout(action.layout),
        undoStack: nextUndo,
        redoStack: [],
        selectedIds: [],
        openFolderId: null,
        previewingBackupId: action.previewingBackupId ?? null,
        missingBackupIds: action.missingBackupIds ? [...action.missingBackupIds] : [],
      };
    }

    case "TOGGLE_DOCK_LOCK": {
      if (!state.draft) return state;
      return {
        ...state,
        draft: {
          ...state.draft,
          dockLocked: !state.draft.dockLocked,
        },
      };
    }

    case "TOGGLE_PAGE_LOCK": {
      if (!state.draft) return state;
      const idx = state.draft.pages.findIndex((p) => p.index === action.pageIndex);
      if (idx < 0) return state;
      const pages = state.draft.pages.map((page, i) =>
        i === idx ? { ...page, locked: !page.locked } : page,
      );
      return {
        ...state,
        draft: {
          ...state.draft,
          pages,
        },
      };
    }

    case "SET_WIDGET_SLOTS": {
      if (!state.draft || Number.isNaN(action.slots)) return state;
      const idx = state.draft.pages.findIndex((p) => p.index === action.pageIndex);
      if (idx < 0) return state;
      const page = state.draft.pages[idx];
      const maxSlots = state.draft.metrics.cols * state.draft.metrics.rows;
      const clamped = Math.max(0, Math.min(maxSlots, Math.trunc(action.slots)));
      const nextOriginal = clamped > 0 ? page.index : null;
      if (
        page.reservedWidgetSlots === clamped &&
        page.originalWidgetPageIndex === nextOriginal
      ) {
        return state;
      }
      const next = cloneLayout(state.draft);
      next.pages[idx].reservedWidgetSlots = clamped;
      next.pages[idx].originalWidgetPageIndex = nextOriginal;
      return commitDraft(state, next);
    }

    case "MOVE_ITEM":
      return handleMoveItem(state, action.itemId, action.target);

    case "CREATE_FOLDER_FROM_DROP":
      return handleCreateFolderFromDrop(
        state,
        action.sourceId,
        action.targetId,
        action.name,
        action.folderId,
      );

    case "GROUP_SELECTION_INTO_FOLDER":
      return handleGroupSelectionIntoFolder(
        state,
        action.name,
        action.folderId,
        action.targetPageIndex,
      );

    case "MOVE_SELECTION_TO_PAGE":
      return handleMoveSelectionToPage(state, action.pageIndex);

    case "MOVE_SELECTION_TO_FOLDER":
      return handleMoveSelectionToFolder(state, action.folderId);

    case "RENAME_FOLDER": {
      if (!state.draft) return state;
      const loc = findFolderLocation(state.draft, action.folderId);
      if (!loc || loc.locked) return state;
      const trimmed = action.name.trim();
      if (!trimmed || trimmed === loc.folder.displayName) return state;
      const next = cloneLayout(state.draft);
      const nextLoc = findFolderLocation(next, action.folderId);
      if (!nextLoc) return state;
      nextLoc.folder.displayName = trimmed;
      return commitDraft(state, next);
    }

    case "SORT_FOLDER_AZ": {
      if (!state.draft) return state;
      const loc = findFolderLocation(state.draft, action.folderId);
      if (!loc || loc.locked) return state;
      const next = cloneLayout(state.draft);
      const nextLoc = findFolderLocation(next, action.folderId);
      if (!nextLoc) return state;
      nextLoc.folder.apps.sort(
        (a, b) =>
          a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }) ||
          a.id.localeCompare(b.id),
      );
      if (layoutsStructurallyEqual(state.draft, next)) return state;
      return commitDraft(state, next);
    }

    case "MERGE_FOLDERS": {
      if (!state.draft || action.sourceFolderId === action.targetFolderId) return state;
      const sourceLoc = findFolderLocation(state.draft, action.sourceFolderId);
      const targetLoc = findFolderLocation(state.draft, action.targetFolderId);
      if (!sourceLoc || !targetLoc) return state;
      if (sourceLoc.locked || targetLoc.locked) return state;
      const next = cloneLayout(state.draft);
      const nextSource = findFolderLocation(next, action.sourceFolderId);
      if (!nextSource) return state;
      const sourceList = getContainerList(next, nextSource.container, nextSource.pageArrayIndex);
      const [removedFolder] = sourceList.splice(nextSource.index, 1);
      if (!removedFolder || removedFolder.type !== "folder") return state;
      const nextTarget = findFolderLocation(next, action.targetFolderId);
      if (!nextTarget) return state;
      nextTarget.folder.apps.push(...removedFolder.apps);
      return commitDraft(state, next);
    }

    case "DISSOLVE_FOLDER": {
      if (!state.draft) return state;
      const loc = findFolderLocation(state.draft, action.folderId);
      if (!loc || loc.locked) return state;
      const next = cloneLayout(state.draft);
      const nextLoc = findFolderLocation(next, action.folderId);
      if (!nextLoc) return state;
      const list = getContainerList(next, nextLoc.container, nextLoc.pageArrayIndex);
      list.splice(nextLoc.index, 1, ...nextLoc.folder.apps);
      return commitDraft(state, next);
    }

    case "ADD_EMPTY_PAGE": {
      if (!state.draft) return state;
      const next = cloneLayout(state.draft);
      next.pages.push({
        index: next.pages.length + 1,
        items: [],
        reservedWidgetSlots: 0,
        locked: false,
        originalWidgetPageIndex: null,
      });
      return commitDraft(state, next);
    }

    case "REORDER_PAGE": {
      if (!state.draft || !canReorderPage(state.draft, action.pageIndex, action.dir)) {
        return state;
      }
      const idx = state.draft.pages.findIndex((p) => p.index === action.pageIndex);
      const swapIdx = idx + action.dir;
      const next = cloneLayout(state.draft);
      const temp = next.pages[idx];
      next.pages[idx] = next.pages[swapIdx];
      next.pages[swapIdx] = temp;
      next.pages = reindexPages(next.pages);
      return commitDraft(state, next);
    }

    case "REMOVE_EMPTY_PAGE": {
      if (!state.draft || !canRemovePage(state.draft, action.pageIndex)) {
        return state;
      }
      const idx = state.draft.pages.findIndex((p) => p.index === action.pageIndex);
      const next = cloneLayout(state.draft);
      next.pages.splice(idx, 1);
      next.pages = reindexPages(next.pages);
      return commitDraft(state, next);
    }

    case "SPILL_OVERFLOW":
      return handleSpillOverflow(state, action.pageIndex);

    case "SET_SELECTION":
      return {
        ...state,
        selectedIds: dedupeIds(action.ids),
      };

    case "OPEN_FOLDER":
      return {
        ...state,
        openFolderId: action.folderId,
      };

    case "UNDO": {
      if (!state.draft || state.undoStack.length === 0) return state;
      const prev = state.undoStack[state.undoStack.length - 1];
      const pruned = pruneSelectionAndFolder(prev, state.selectedIds, state.openFolderId);
      return {
        ...state,
        draft: prev,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack, state.draft],
        selectedIds: pruned.selectedIds,
        openFolderId: pruned.openFolderId,
        previewingBackupId: null,
        missingBackupIds: computeMissingBackupIds(prev, state.liveLayout),
      };
    }

    case "REDO": {
      if (!state.draft || state.redoStack.length === 0) return state;
      const next = state.redoStack[state.redoStack.length - 1];
      const pruned = pruneSelectionAndFolder(next, state.selectedIds, state.openFolderId);
      return {
        ...state,
        draft: next,
        undoStack: [...state.undoStack.slice(-(MAX_UNDO_STACK - 1)), state.draft],
        redoStack: state.redoStack.slice(0, -1),
        selectedIds: pruned.selectedIds,
        openFolderId: pruned.openFolderId,
        previewingBackupId: null,
        missingBackupIds: computeMissingBackupIds(next, state.liveLayout),
      };
    }

    case "RESET_TO_LIVE": {
      if (!state.liveLayout) return state;
      return {
        ...state,
        draft: cloneLayout(state.liveLayout),
        undoStack: [],
        redoStack: [],
        selectedIds: [],
        openFolderId: null,
        previewingBackupId: null,
        missingBackupIds: [],
      };
    }
  }
}
