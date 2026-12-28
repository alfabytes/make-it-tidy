import type { DeviceMetrics, LayoutModel, PageItem, PageModel } from "./types";

export interface OverCapacityEntry {
  /** `0` represents the Dock; `1..N` represent Home Screen pages. */
  pageIndex: number;
  count: number;
  capacity: number;
}

export interface LayoutDiff {
  hasChanges: boolean;
  pagesBefore: number;
  pagesAfter: number;
  foldersBefore: number;
  foldersAfter: number;
  appsMoved: number;
  overCapacityPages: OverCapacityEntry[];
  intermediateEmptyPages: number[];
  canReorderPage: (pageIndex: number, dir: -1 | 1) => boolean;
  canRemovePage: (pageIndex: number) => boolean;
}

export function pageCapacity(page: PageModel, metrics: DeviceMetrics): number {
  return Math.max(0, metrics.cols * metrics.rows - page.reservedWidgetSlots);
}

export function isWidgetPinned(page: PageModel): boolean {
  return page.originalWidgetPageIndex !== null || page.reservedWidgetSlots > 0;
}

export function stripTrailingEmptyPages(pages: PageModel[]): PageModel[] {
  let end = pages.length;
  while (end > 0 && pages[end - 1].items.length === 0 && pages[end - 1].reservedWidgetSlots === 0) {
    end -= 1;
  }
  return pages.slice(0, end);
}

export function canReorderPage(layout: LayoutModel, pageIndex: number, dir: -1 | 1): boolean {
  if (dir !== -1 && dir !== 1) return false;
  const idx = layout.pages.findIndex((p) => p.index === pageIndex);
  if (idx < 0) return false;
  const targetIdx = idx + dir;
  if (targetIdx < 0 || targetIdx >= layout.pages.length) return false;
  const source = layout.pages[idx];
  const neighbor = layout.pages[targetIdx];
  if (source.locked || neighbor.locked) return false;
  if (isWidgetPinned(source) || isWidgetPinned(neighbor)) return false;
  return true;
}

export function canRemovePage(layout: LayoutModel, pageIndex: number): boolean {
  const idx = layout.pages.findIndex((p) => p.index === pageIndex);
  if (idx < 0) return false;
  const page = layout.pages[idx];
  if (page.items.length > 0 || page.locked || isWidgetPinned(page)) return false;
  for (let k = idx + 1; k < layout.pages.length; k += 1) {
    const later = layout.pages[k];
    if (later.locked || isWidgetPinned(later)) return false;
  }
  return true;
}

function itemsEqual(a: PageItem[], b: PageItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left.type !== right.type || left.id !== right.id) return false;
    if (left.type === "folder" && right.type === "folder") {
      if (left.displayName !== right.displayName) return false;
      if (left.apps.length !== right.apps.length) return false;
      for (let j = 0; j < left.apps.length; j += 1) {
        if (left.apps[j].id !== right.apps[j].id) return false;
      }
    }
  }
  return true;
}

/**
 * Compares layout content relevant to SpringBoard state and widget reservation,
 * ignoring UI guardrail lock flags (`dockLocked`, `page.locked`).
 */
export function layoutsStructurallyEqual(a: LayoutModel, b: LayoutModel): boolean {
  if (!itemsEqual(a.dock, b.dock)) return false;
  if (a.pages.length !== b.pages.length) return false;
  for (let i = 0; i < a.pages.length; i += 1) {
    const left = a.pages[i];
    const right = b.pages[i];
    if (left.index !== right.index) return false;
    if (left.reservedWidgetSlots !== right.reservedWidgetSlots) return false;
    if (left.originalWidgetPageIndex !== right.originalWidgetPageIndex) return false;
    if (!itemsEqual(left.items, right.items)) return false;
  }
  return true;
}

function countFolders(layout: LayoutModel): number {
  let count = 0;
  for (const item of layout.dock) {
    if (item.type === "folder") count += 1;
  }
  for (const page of layout.pages) {
    for (const item of page.items) {
      if (item.type === "folder") count += 1;
    }
  }
  return count;
}

function mapAppLocations(layout: LayoutModel): Map<string, string> {
  const locations = new Map<string, string>();
  const record = (prefix: string, items: PageItem[]) => {
    for (const item of items) {
      if (item.type === "app") {
        locations.set(item.id, prefix);
      } else {
        const folderKey = `${prefix}:folder:${item.id}`;
        for (const app of item.apps) {
          locations.set(app.id, folderKey);
        }
      }
    }
  };
  record("dock", layout.dock);
  for (const page of layout.pages) {
    record(`page:${page.index}`, page.items);
  }
  return locations;
}

export function computeLayoutDiff(live: LayoutModel, draft: LayoutModel): LayoutDiff {
  const liveLocations = mapAppLocations(live);
  const draftLocations = mapAppLocations(draft);
  let appsMoved = 0;
  for (const [appId, draftLoc] of draftLocations) {
    if (liveLocations.get(appId) !== draftLoc) {
      appsMoved += 1;
    }
  }

  const overCapacityPages: OverCapacityEntry[] = [];
  if (draft.dock.length > draft.metrics.dockMax) {
    overCapacityPages.push({
      pageIndex: 0,
      count: draft.dock.length,
      capacity: draft.metrics.dockMax,
    });
  }
  for (const page of draft.pages) {
    const capacity = pageCapacity(page, draft.metrics);
    if (page.items.length > capacity) {
      overCapacityPages.push({
        pageIndex: page.index,
        count: page.items.length,
        capacity,
      });
    }
  }

  const effectivePages = stripTrailingEmptyPages(draft.pages);
  const slotsPerPage = draft.metrics.cols * draft.metrics.rows;
  const intermediateEmptyPages: number[] = [];
  for (let i = 0; i < effectivePages.length - 1; i += 1) {
    const page = effectivePages[i];
    const isAllowedWidgetOnly = page.locked && page.reservedWidgetSlots === slotsPerPage;
    if (page.items.length === 0 && !isAllowedWidgetOnly) {
      intermediateEmptyPages.push(page.index);
    }
  }

  return {
    hasChanges: !layoutsStructurallyEqual(live, draft),
    pagesBefore: live.pages.length,
    pagesAfter: draft.pages.length,
    foldersBefore: countFolders(live),
    foldersAfter: countFolders(draft),
    appsMoved,
    overCapacityPages,
    intermediateEmptyPages,
    canReorderPage: (pageIndex, dir) => canReorderPage(draft, pageIndex, dir),
    canRemovePage: (pageIndex) => canRemovePage(draft, pageIndex),
  };
}
