import { describe, expect, it } from "vitest";
import {
  canRemovePage,
  canReorderPage,
  computeLayoutDiff,
  pageCapacity,
} from "../diff";
import type { AppItem, DeviceMetrics, FolderItem, LayoutModel, PageItem, PageModel } from "../types";

const METRICS: DeviceMetrics = {
  cols: 4,
  rows: 4,
  maxPages: 15,
  dockMax: 4,
  folderCols: 3,
  folderRows: 3,
  folderMaxPages: 15,
};

function makeApp(id: string, name?: string): AppItem {
  return {
    type: "app",
    id,
    bundleId: id,
    displayName: name ?? id,
    isWebClip: false,
    iconModDate: null,
    rawKey: id,
  };
}

function makeFolder(id: string, name: string, apps: AppItem[]): FolderItem {
  return {
    type: "folder",
    id,
    displayName: name,
    apps,
  };
}

function makePage(index: number, items: PageItem[], overrides: Partial<PageModel> = {}): PageModel {
  return {
    index,
    items,
    reservedWidgetSlots: 0,
    locked: false,
    originalWidgetPageIndex: null,
    ...overrides,
  };
}

function makeLayout(pages: PageModel[], dock: PageItem[] = [], dockLocked = true): LayoutModel {
  return {
    metrics: METRICS,
    dock,
    dockLocked,
    pages,
  };
}

describe("diff helpers", () => {
  it("computes page capacity clamped to non-negative", () => {
    expect(pageCapacity(makePage(1, [], { reservedWidgetSlots: 0 }), METRICS)).toBe(16);
    expect(pageCapacity(makePage(1, [], { reservedWidgetSlots: 8 }), METRICS)).toBe(8);
    expect(pageCapacity(makePage(1, [], { reservedWidgetSlots: 16 }), METRICS)).toBe(0);
    expect(pageCapacity(makePage(1, [], { reservedWidgetSlots: 20 }), METRICS)).toBe(0);
  });

  it("computeLayoutDiff reports no changes for identical layouts", () => {
    const live = makeLayout([
      makePage(1, [makeApp("a"), makeFolder("f1", "Tools", [makeApp("b"), makeApp("c")])]),
    ], [makeApp("phone")]);
    const draft = structuredClone(live);

    const diff = computeLayoutDiff(live, draft);
    expect(diff.hasChanges).toBe(false);
    expect(diff.pagesBefore).toBe(1);
    expect(diff.pagesAfter).toBe(1);
    expect(diff.foldersBefore).toBe(1);
    expect(diff.foldersAfter).toBe(1);
    expect(diff.appsMoved).toBe(0);
    expect(diff.overCapacityPages).toEqual([]);
    expect(diff.intermediateEmptyPages).toEqual([]);
  });

  it("computeLayoutDiff accurately counts moved apps, folder deltas, over-capacity pages, and intermediate empty pages", () => {
    const live = makeLayout(
      [
        makePage(1, [
          makeApp("a"),
          makeApp("b"),
          makeFolder("f1", "Work", [makeApp("c"), makeApp("d")]),
        ]),
        makePage(2, [makeApp("e")]),
      ],
      [makeApp("phone")],
    );

    const manyItems = Array.from({ length: 18 }, (_, i) => makeApp(`p3-${i}`));
    const draft = makeLayout(
      [
        makePage(1, [
          makeFolder("f1", "Work", [makeApp("c"), makeApp("d"), makeApp("a")]),
          makeFolder("f2", "Social", [makeApp("b")]),
        ]),
        makePage(2, []), // intermediate empty page
        makePage(3, [makeApp("e"), ...manyItems.slice(0, 17)], { reservedWidgetSlots: 0 }),
        makePage(4, [manyItems[17]], { reservedWidgetSlots: 16 }), // capacity 0, count 1 -> over capacity
        makePage(5, []), // trailing empty page -> NOT intermediate
      ],
      [makeApp("phone"), makeApp("d1"), makeApp("d2"), makeApp("d3"), makeApp("d4")], // dock overflow 5/4
    );

    const diff = computeLayoutDiff(live, draft);
    expect(diff.hasChanges).toBe(true);
    expect(diff.pagesBefore).toBe(2);
    expect(diff.pagesAfter).toBe(5);
    expect(diff.foldersBefore).toBe(1);
    expect(diff.foldersAfter).toBe(2);
    // Moved: a (page:1 -> page:1:folder:f1), b (page:1 -> page:1:folder:f2), e (page:2 -> page:3),
    // plus 18 new p3-* and 4 new d* apps not present in live
    expect(diff.appsMoved).toBe(3 + 18 + 4);
    expect(diff.overCapacityPages).toEqual([
      { pageIndex: 0, count: 5, capacity: 4 },
      { pageIndex: 3, count: 18, capacity: 16 },
      { pageIndex: 4, count: 1, capacity: 0 },
    ]);
    expect(diff.intermediateEmptyPages).toEqual([2]);
  });

  it("excludes locked-only widget-full empty pages from intermediateEmptyPages", () => {
    const live = makeLayout([
      makePage(1, [], { reservedWidgetSlots: 16, locked: true, originalWidgetPageIndex: 1 }),
      makePage(2, [makeApp("a")]),
    ]);
    const diff = computeLayoutDiff(live, live);
    expect(diff.intermediateEmptyPages).toEqual([]);

    // Unlocked or partially-reserved empty intermediate page IS flagged
    const partial = makeLayout([
      makePage(1, [], { reservedWidgetSlots: 8, locked: true, originalWidgetPageIndex: 1 }),
      makePage(2, [makeApp("a")]),
    ]);
    expect(computeLayoutDiff(live, partial).intermediateEmptyPages).toEqual([1]);

    const unlockedFull = makeLayout([
      makePage(1, [], { reservedWidgetSlots: 16, locked: false, originalWidgetPageIndex: 1 }),
      makePage(2, [makeApp("a")]),
    ]);
    expect(computeLayoutDiff(live, unlockedFull).intermediateEmptyPages).toEqual([1]);
  });

  it("treats lock toggles alone as hasChanges=false, but widget slot/rename/order changes as hasChanges=true", () => {
    const live = makeLayout([
      makePage(1, [makeApp("a"), makeFolder("f1", "Old", [makeApp("b"), makeApp("c")])], { locked: true }),
    ]);

    const unlockedOnly = makeLayout(
      [makePage(1, [makeApp("a"), makeFolder("f1", "Old", [makeApp("b"), makeApp("c")])], { locked: false })],
      [],
      false,
    );
    expect(computeLayoutDiff(live, unlockedOnly).hasChanges).toBe(false);

    const renamedFolder = makeLayout([
      makePage(1, [makeApp("a"), makeFolder("f1", "New", [makeApp("b"), makeApp("c")])], { locked: true }),
    ]);
    const renameDiff = computeLayoutDiff(live, renamedFolder);
    expect(renameDiff.hasChanges).toBe(true);
    expect(renameDiff.appsMoved).toBe(0);

    const reorderedFolder = makeLayout([
      makePage(1, [makeApp("a"), makeFolder("f1", "Old", [makeApp("c"), makeApp("b")])], { locked: true }),
    ]);
    expect(computeLayoutDiff(live, reorderedFolder).hasChanges).toBe(true);

    const widgetChanged = makeLayout([
      makePage(1, [makeApp("a"), makeFolder("f1", "Old", [makeApp("b"), makeApp("c")])], {
        locked: true,
        reservedWidgetSlots: 4,
        originalWidgetPageIndex: 1,
      }),
    ]);
    expect(computeLayoutDiff(live, widgetChanged).hasChanges).toBe(true);
  });

  it("pins widget-bearing and locked pages in canReorderPage and canRemovePage", () => {
    const layout = makeLayout([
      makePage(1, []),
      makePage(2, [makeApp("a")], { originalWidgetPageIndex: 2, reservedWidgetSlots: 4 }),
      makePage(3, []),
      makePage(4, [makeApp("b")]),
      makePage(5, [], { locked: true }),
    ]);

    expect(canReorderPage(layout, 1, -1)).toBe(false); // out of bounds
    expect(canReorderPage(layout, 1, 1)).toBe(false); // neighbor page 2 is widget-pinned
    expect(canReorderPage(layout, 2, -1)).toBe(false); // page 2 is widget-pinned
    expect(canReorderPage(layout, 2, 1)).toBe(false); // page 2 is widget-pinned
    expect(canReorderPage(layout, 3, -1)).toBe(false); // neighbor page 2 is widget-pinned
    expect(canReorderPage(layout, 3, 1)).toBe(true); // pages 3 & 4 are both unlocked and unpinned
    expect(canReorderPage(layout, 4, 1)).toBe(false); // neighbor page 5 is locked
    expect(canReorderPage(layout, 5, -1)).toBe(false); // page 5 is locked

    expect(canRemovePage(layout, 1)).toBe(false); // before widget-pinned page 2 & locked page 5
    expect(canRemovePage(layout, 2)).toBe(false); // non-empty and widget-pinned
    expect(canRemovePage(layout, 3)).toBe(false); // before locked page 5
    expect(canRemovePage(layout, 4)).toBe(false); // non-empty and before locked page 5
    expect(canRemovePage(layout, 5)).toBe(false); // locked

    const cleanAfterWidget = makeLayout([
      makePage(1, []),
      makePage(2, [makeApp("a")], { originalWidgetPageIndex: 2, reservedWidgetSlots: 4 }),
      makePage(3, []),
      makePage(4, [makeApp("b")]),
    ]);
    const diff = computeLayoutDiff(cleanAfterWidget, cleanAfterWidget);
    expect(diff.canRemovePage(1)).toBe(false);
    expect(diff.canRemovePage(3)).toBe(true);
    expect(diff.canRemovePage(4)).toBe(false);
    expect(diff.canReorderPage(3, 1)).toBe(true);
    expect(diff.canReorderPage(2, 1)).toBe(false);
  });

  it("treats reservedWidgetSlots > 0 as pinned even if originalWidgetPageIndex is null", () => {
    const layout = makeLayout([
      makePage(1, []),
      makePage(2, [], { reservedWidgetSlots: 4, originalWidgetPageIndex: null }),
    ]);

    expect(canReorderPage(layout, 1, 1)).toBe(false);
    expect(canReorderPage(layout, 2, -1)).toBe(false);
    expect(canRemovePage(layout, 1)).toBe(false);
    expect(canRemovePage(layout, 2)).toBe(false);
  });

  it("flags an app as moved when live has duplicate/missing differences cleanly", () => {
    const live = makeLayout([makePage(1, [makeApp("a"), makeApp("b")])]);
    const draft = makeLayout([makePage(1, [makeApp("a")])]);
    const diff = computeLayoutDiff(live, draft);
    expect(diff.hasChanges).toBe(true);
    expect(diff.appsMoved).toBe(0);
  });
});
