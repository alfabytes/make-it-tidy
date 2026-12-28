import { describe, expect, it } from "vitest";
import { computeLayoutDiff } from "../diff";
import {
  editorReducer,
  initialEditorState,
  MAX_UNDO_STACK,
  type EditorAction,
  type EditorState,
} from "../editorReducer";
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

function loadState(pages: PageModel[], dock: PageItem[] = [], dockLocked = true): EditorState {
  const layout: LayoutModel = {
    metrics: METRICS,
    dock,
    dockLocked,
    pages,
  };
  return editorReducer(initialEditorState, { type: "LOAD_LIVE", layout });
}

function dispatchAll(state: EditorState, actions: EditorAction[]): EditorState {
  return actions.reduce(editorReducer, state);
}

describe("editorReducer", () => {
  it("blocks manual drops, folder edits, and selection moves on locked pages and locked Dock", () => {
    const start = loadState(
      [
        makePage(1, [makeApp("a"), makeFolder("f1", "LockedFolder", [makeApp("fa"), makeApp("fb")])], {
          locked: true,
        }),
        makePage(2, [makeApp("b"), makeApp("c"), makeFolder("f2", "OpenFolder", [makeApp("fc")])]),
      ],
      [makeApp("phone")],
      true,
    );

    const blockedActions: EditorAction[] = [
      // Move into locked page or locked dock
      { type: "MOVE_ITEM", itemId: "b", target: { kind: "page", pageIndex: 1 } },
      { type: "MOVE_ITEM", itemId: "b", target: { kind: "dock" } },
      { type: "MOVE_ITEM", itemId: "b", target: { kind: "folder", folderId: "f1" } },
      // Move out of locked page or locked dock
      { type: "MOVE_ITEM", itemId: "a", target: { kind: "page", pageIndex: 2 } },
      { type: "MOVE_ITEM", itemId: "phone", target: { kind: "page", pageIndex: 2 } },
      // Folder creation touching locked container
      { type: "CREATE_FOLDER_FROM_DROP", sourceId: "b", targetId: "a" },
      { type: "CREATE_FOLDER_FROM_DROP", sourceId: "a", targetId: "b" },
      { type: "CREATE_FOLDER_FROM_DROP", sourceId: "phone", targetId: "b" },
      // Folder edits on locked page
      { type: "RENAME_FOLDER", folderId: "f1", name: "Renamed" },
      { type: "SORT_FOLDER_AZ", folderId: "f1" },
      { type: "DISSOLVE_FOLDER", folderId: "f1" },
      { type: "MERGE_FOLDERS", sourceFolderId: "f1", targetFolderId: "f2" },
      { type: "MERGE_FOLDERS", sourceFolderId: "f2", targetFolderId: "f1" },
      // Spill on locked page
      { type: "SPILL_OVERFLOW", pageIndex: 1 },
      // Reorder/remove locked page
      { type: "REORDER_PAGE", pageIndex: 1, dir: 1 },
      { type: "REORDER_PAGE", pageIndex: 2, dir: -1 },
    ];

    for (const action of blockedActions) {
      const next = editorReducer(start, action);
      expect(next.draft).toEqual(start.draft);
      expect(next.undoStack).toHaveLength(0);
    }

    // Selection moves touching locked source or target
    const withLockedSel = editorReducer(start, { type: "SET_SELECTION", ids: ["a", "b"] });
    expect(editorReducer(withLockedSel, { type: "MOVE_SELECTION_TO_PAGE", pageIndex: 2 }).undoStack).toHaveLength(0);
    expect(editorReducer(withLockedSel, { type: "MOVE_SELECTION_TO_FOLDER", folderId: "f2" }).undoStack).toHaveLength(0);
    expect(editorReducer(withLockedSel, { type: "GROUP_SELECTION_INTO_FOLDER", name: "Grp" }).undoStack).toHaveLength(0);

    const withOpenSel = editorReducer(start, { type: "SET_SELECTION", ids: ["b", "c"] });
    expect(editorReducer(withOpenSel, { type: "MOVE_SELECTION_TO_PAGE", pageIndex: 1 }).undoStack).toHaveLength(0);
    expect(editorReducer(withOpenSel, { type: "MOVE_SELECTION_TO_FOLDER", folderId: "f1" }).undoStack).toHaveLength(0);

    // Unlocking Page 1 via TOGGLE_PAGE_LOCK then allows MOVE_ITEM and records Undo snapshot
    const unlocked = editorReducer(start, { type: "TOGGLE_PAGE_LOCK", pageIndex: 1 });
    expect(unlocked.draft?.pages[0].locked).toBe(false);
    expect(unlocked.undoStack).toHaveLength(0);

    const moved = editorReducer(unlocked, {
      type: "MOVE_ITEM",
      itemId: "b",
      target: { kind: "page", pageIndex: 1, index: 0 },
    });
    expect(moved.draft?.pages[0].items.map((i) => i.id)).toEqual(["b", "a", "f1"]);
    expect(moved.draft?.pages[1].items.map((i) => i.id)).toEqual(["c", "f2"]);
    expect(moved.undoStack).toHaveLength(1);

    // Unlocking Dock allows moving into Dock
    const dockUnlocked = editorReducer(moved, { type: "TOGGLE_DOCK_LOCK" });
    const movedToDock = editorReducer(dockUnlocked, {
      type: "MOVE_ITEM",
      itemId: "c",
      target: { kind: "dock" },
    });
    expect(movedToDock.draft?.dock.map((i) => i.id)).toEqual(["phone", "c"]);
    expect(movedToDock.undoStack).toHaveLength(2);
  });

  it("allows temporary over-capacity on drop/dissolve and resolves via SPILL_OVERFLOW skipping locked pages", () => {
    const page1Items: PageItem[] = [
      ...Array.from({ length: 15 }, (_, i) => makeApp(`p1-${i}`)),
      makeFolder("big", "Big", [
        makeApp("x1"),
        makeApp("x2"),
        makeApp("x3"),
        makeApp("x4"),
        makeApp("x5"),
      ]),
    ];

    // Page 2 is locked (must be skipped), Page 3 has capacity 2 left (14/16), remaining 2 create Page 4
    const page3Items: PageItem[] = Array.from({ length: 14 }, (_, i) => makeApp(`p3-${i}`));
    const start = loadState([
      makePage(1, page1Items),
      makePage(2, [makeApp("locked-item")], { locked: true }),
      makePage(3, page3Items),
    ]);

    const dissolved = editorReducer(start, { type: "DISSOLVE_FOLDER", folderId: "big" });
    expect(dissolved.draft?.pages[0].items).toHaveLength(20);
    const overDiff = computeLayoutDiff(dissolved.liveLayout!, dissolved.draft!);
    expect(overDiff.overCapacityPages).toEqual([{ pageIndex: 1, count: 20, capacity: 16 }]);

    const spilled = editorReducer(dissolved, { type: "SPILL_OVERFLOW", pageIndex: 1 });
    expect(spilled.draft?.pages).toHaveLength(4);
    expect(spilled.draft?.pages[0].items).toHaveLength(16);
    expect(spilled.draft?.pages[0].items[15].id).toBe("x1");
    // Page 2 locked -> untouched
    expect(spilled.draft?.pages[1].items.map((i) => i.id)).toEqual(["locked-item"]);
    // Page 3 got x2, x3
    expect(spilled.draft?.pages[2].items).toHaveLength(16);
    expect(spilled.draft?.pages[2].items.slice(14).map((i) => i.id)).toEqual(["x2", "x3"]);
    // Page 4 created with x4, x5
    expect(spilled.draft?.pages[3].index).toBe(4);
    expect(spilled.draft?.pages[3].items.map((i) => i.id)).toEqual(["x4", "x5"]);

    const cleanDiff = computeLayoutDiff(spilled.liveLayout!, spilled.draft!);
    expect(cleanDiff.overCapacityPages).toEqual([]);
  });

  it("pins widget-bearing pages against page reorder or empty-page removal before them", () => {
    const start = loadState([
      makePage(1, []),
      makePage(2, [makeApp("w")], { originalWidgetPageIndex: 2, reservedWidgetSlots: 4 }),
      makePage(3, []),
      makePage(4, [makeApp("a")]),
    ]);

    expect(editorReducer(start, { type: "REORDER_PAGE", pageIndex: 2, dir: -1 }).undoStack).toHaveLength(0);
    expect(editorReducer(start, { type: "REORDER_PAGE", pageIndex: 1, dir: 1 }).undoStack).toHaveLength(0);
    expect(editorReducer(start, { type: "REMOVE_EMPTY_PAGE", pageIndex: 1 }).undoStack).toHaveLength(0);

    // Reordering and removing pages strictly AFTER Page 2 succeeds and re-indexes cleanly
    const reordered = editorReducer(start, { type: "REORDER_PAGE", pageIndex: 3, dir: 1 });
    expect(reordered.draft?.pages.map((p) => p.index)).toEqual([1, 2, 3, 4]);
    expect(reordered.draft?.pages[2].items.map((i) => i.id)).toEqual(["a"]);
    expect(reordered.draft?.pages[3].items).toEqual([]);
    expect(reordered.undoStack).toHaveLength(1);

    const removed = editorReducer(reordered, { type: "REMOVE_EMPTY_PAGE", pageIndex: 4 });
    expect(removed.draft?.pages.map((p) => p.index)).toEqual([1, 2, 3]);
    expect(removed.undoStack).toHaveLength(2);
  });

  it("supports SET_WIDGET_SLOTS on locked pages and updates originalWidgetPageIndex", () => {
    const start = loadState([
      makePage(1, [makeApp("a"), makeApp("b")], { locked: true }),
    ]);

    const reserved = editorReducer(start, { type: "SET_WIDGET_SLOTS", pageIndex: 1, slots: 99 });
    expect(reserved.draft?.pages[0].reservedWidgetSlots).toBe(16);
    expect(reserved.draft?.pages[0].originalWidgetPageIndex).toBe(1);
    expect(reserved.undoStack).toHaveLength(1);

    // Same clamped value is a no-op
    const noop = editorReducer(reserved, { type: "SET_WIDGET_SLOTS", pageIndex: 1, slots: 16 });
    expect(noop.undoStack).toHaveLength(1);

    // Resetting to 0 clears originalWidgetPageIndex
    const cleared = editorReducer(reserved, { type: "SET_WIDGET_SLOTS", pageIndex: 1, slots: 0 });
    expect(cleared.draft?.pages[0].reservedWidgetSlots).toBe(0);
    expect(cleared.draft?.pages[0].originalWidgetPageIndex).toBeNull();
    expect(cleared.undoStack).toHaveLength(2);
  });

  it("automatically removes now-empty folders when last app is dragged out or moved via selection", () => {
    const start = loadState([
      makePage(1, [
        makeFolder("solo", "Solo", [makeApp("a")]),
        makeFolder("pair", "Pair", [makeApp("b"), makeApp("c")]),
      ]),
      makePage(2, []),
    ]);

    const opened = editorReducer(start, { type: "OPEN_FOLDER", folderId: "solo" });
    const draggedOut = editorReducer(opened, {
      type: "MOVE_ITEM",
      itemId: "a",
      target: { kind: "page", pageIndex: 2 },
    });
    expect(draggedOut.draft?.pages[0].items.map((i) => i.id)).toEqual(["pair"]);
    expect(draggedOut.draft?.pages[1].items.map((i) => i.id)).toEqual(["a"]);
    expect(draggedOut.openFolderId).toBeNull();

    // Multi-select all remaining apps in "pair" and move to Page 2
    const selected = editorReducer(draggedOut, { type: "SET_SELECTION", ids: ["b", "c"] });
    const emptiedBySelection = editorReducer(selected, {
      type: "MOVE_SELECTION_TO_PAGE",
      pageIndex: 2,
    });
    expect(emptiedBySelection.draft?.pages[0].items).toEqual([]);
    expect(emptiedBySelection.draft?.pages[1].items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(emptiedBySelection.selectedIds).toEqual([]);
  });

  it("prevents nesting folders inside folders", () => {
    const start = loadState([
      makePage(1, [
        makeFolder("f1", "One", [makeApp("a")]),
        makeFolder("f2", "Two", [makeApp("b")]),
      ]),
    ]);

    const moveIntoFolder = editorReducer(start, {
      type: "MOVE_ITEM",
      itemId: "f1",
      target: { kind: "folder", folderId: "f2" },
    });
    expect(moveIntoFolder.undoStack).toHaveLength(0);

    const dropFolderOnApp = editorReducer(start, {
      type: "CREATE_FOLDER_FROM_DROP",
      sourceId: "f1",
      targetId: "b",
    });
    expect(dropFolderOnApp.undoStack).toHaveLength(0);
  });

  it("supports multi-select grouping, folder rename/sort/merge/dissolve, and full Undo/Redo", () => {
    const start = loadState([
      makePage(1, [
        makeApp("z", "Zebra"),
        makeApp("a", "Apple"),
        makeApp("m", "Mango"),
        makeFolder("f-extra", "Extra", [makeApp("b", "Banana")]),
      ]),
    ]);

    const s1 = dispatchAll(start, [
      { type: "SET_SELECTION", ids: ["z", "a", "m"] },
      { type: "GROUP_SELECTION_INTO_FOLDER", name: "Zoo", folderId: "f-zoo" },
    ]);
    expect(s1.draft?.pages[0].items).toHaveLength(2);
    const zoo = s1.draft?.pages[0].items[0] as FolderItem;
    expect(zoo.id).toBe("f-zoo");
    expect(zoo.displayName).toBe("Zoo");
    expect(zoo.apps.map((x) => x.id)).toEqual(["z", "a", "m"]);
    expect(s1.selectedIds).toEqual([]);

    const s2 = editorReducer(s1, { type: "RENAME_FOLDER", folderId: "f-zoo", name: "  Fruits  " });
    expect((s2.draft?.pages[0].items[0] as FolderItem).displayName).toBe("Fruits");

    const s3 = editorReducer(s2, { type: "SORT_FOLDER_AZ", folderId: "f-zoo" });
    expect((s3.draft?.pages[0].items[0] as FolderItem).apps.map((x) => x.id)).toEqual(["a", "m", "z"]);

    const s4 = editorReducer(s3, {
      type: "MERGE_FOLDERS",
      sourceFolderId: "f-extra",
      targetFolderId: "f-zoo",
    });
    expect(s4.draft?.pages[0].items).toHaveLength(1);
    expect((s4.draft?.pages[0].items[0] as FolderItem).apps.map((x) => x.id)).toEqual(["a", "m", "z", "b"]);

    const s5 = editorReducer(s4, { type: "DISSOLVE_FOLDER", folderId: "f-zoo" });
    expect(s5.draft?.pages[0].items.map((i) => i.id)).toEqual(["a", "m", "z", "b"]);

    // Undo all 5 steps one by one
    const u4 = editorReducer(s5, { type: "UNDO" });
    expect(u4.draft).toEqual(s4.draft);
    const u3 = editorReducer(u4, { type: "UNDO" });
    expect(u3.draft).toEqual(s3.draft);
    const u2 = editorReducer(u3, { type: "UNDO" });
    expect(u2.draft).toEqual(s2.draft);
    const u1 = editorReducer(u2, { type: "UNDO" });
    expect(u1.draft).toEqual(s1.draft);
    const u0 = editorReducer(u1, { type: "UNDO" });
    expect(u0.draft).toEqual(start.draft);
    expect(u0.redoStack).toHaveLength(5);

    // Redo all 5 steps back to s5
    const r5 = dispatchAll(u0, [
      { type: "REDO" },
      { type: "REDO" },
      { type: "REDO" },
      { type: "REDO" },
      { type: "REDO" },
    ]);
    expect(r5.draft).toEqual(s5.draft);
    expect(r5.redoStack).toHaveLength(0);

    // Any new mutation after Undo clears redoStack
    const branched = editorReducer(u3, { type: "ADD_EMPTY_PAGE" });
    expect(branched.redoStack).toHaveLength(0);
  });

  it("caps undoStack at 100 entries", () => {
    let state = loadState([makePage(1, [makeApp("a"), makeApp("b")])]);
    for (let i = 0; i < MAX_UNDO_STACK + 15; i++) {
      state = editorReducer(state, {
        type: "MOVE_ITEM",
        itemId: i % 2 === 0 ? "a" : "b",
        target: { kind: "page", pageIndex: 1, index: 1 },
      });
    }
    expect(state.undoStack).toHaveLength(MAX_UNDO_STACK);
  });

  it("handles CREATE_FOLDER_FROM_DROP, MOVE_SELECTION_TO_FOLDER, APPLY_DRAFT_SNAPSHOT, and RESET_TO_LIVE", () => {
    const start = loadState([
      makePage(1, [makeApp("a"), makeApp("b"), makeApp("c"), makeApp("d")]),
    ]);

    const grouped = editorReducer(start, {
      type: "CREATE_FOLDER_FROM_DROP",
      sourceId: "c",
      targetId: "a",
      name: "Pair",
      folderId: "f-pair",
    });
    expect(grouped.draft?.pages[0].items.map((i) => i.id)).toEqual(["f-pair", "b", "d"]);
    expect((grouped.draft?.pages[0].items[0] as FolderItem).apps.map((x) => x.id)).toEqual(["a", "c"]);

    const movedSel = dispatchAll(grouped, [
      { type: "SET_SELECTION", ids: ["b", "d"] },
      { type: "MOVE_SELECTION_TO_FOLDER", folderId: "f-pair" },
    ]);
    expect(movedSel.draft?.pages[0].items).toHaveLength(1);
    expect((movedSel.draft?.pages[0].items[0] as FolderItem).apps.map((x) => x.id)).toEqual([
      "a",
      "c",
      "b",
      "d",
    ]);

    const backupLayout: LayoutModel = {
      metrics: METRICS,
      dock: [],
      dockLocked: true,
      pages: [makePage(1, [makeApp("a"), makeApp("b")])],
    };
    const previewed = editorReducer(movedSel, {
      type: "APPLY_DRAFT_SNAPSHOT",
      layout: backupLayout,
      previewingBackupId: "bkp-1",
      missingBackupIds: ["c", "d"],
    });
    expect(previewed.previewingBackupId).toBe("bkp-1");
    expect(previewed.missingBackupIds).toEqual(["c", "d"]);
    expect(previewed.draft?.pages[0].items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(previewed.undoStack).toHaveLength(movedSel.undoStack.length + 1);

    const reset = editorReducer(previewed, { type: "RESET_TO_LIVE" });
    expect(reset.draft).toEqual(start.liveLayout);
    expect(reset.undoStack).toHaveLength(0);
    expect(reset.redoStack).toHaveLength(0);
    expect(reset.previewingBackupId).toBeNull();
    expect(reset.missingBackupIds).toEqual([]);
  });

  it("handles same-page MOVE_ITEM reordering matching arrayMove and ignores no-op moves", () => {
    const start = loadState([
      makePage(1, [makeApp("a"), makeApp("b"), makeApp("c"), makeApp("d")]),
    ]);

    const noop = editorReducer(start, {
      type: "MOVE_ITEM",
      itemId: "b",
      target: { kind: "page", pageIndex: 1, index: 1 },
    });
    expect(noop.undoStack).toHaveLength(0);

    const forward = editorReducer(start, {
      type: "MOVE_ITEM",
      itemId: "a",
      target: { kind: "page", pageIndex: 1, index: 2 },
    });
    expect(forward.draft?.pages[0].items.map((i) => i.id)).toEqual(["b", "c", "a", "d"]);
    expect(forward.undoStack).toHaveLength(1);

    const backward = editorReducer(forward, {
      type: "MOVE_ITEM",
      itemId: "a",
      target: { kind: "page", pageIndex: 1, index: 0 },
    });
    expect(backward.draft?.pages[0].items.map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
    expect(backward.undoStack).toHaveLength(2);
  });

  it("prunes stale openFolderId and selectedIds on UNDO", () => {
    const start = loadState([makePage(1, [makeApp("a"), makeApp("b")])]);
    const grouped = editorReducer(start, {
      type: "CREATE_FOLDER_FROM_DROP",
      sourceId: "b",
      targetId: "a",
      folderId: "f-new",
    });
    const selectedAndOpen = dispatchAll(grouped, [
      { type: "OPEN_FOLDER", folderId: "f-new" },
      { type: "SET_SELECTION", ids: ["f-new", "a"] },
    ]);
    const undone = editorReducer(selectedAndOpen, { type: "UNDO" });
    expect(undone.openFolderId).toBeNull();
    expect(undone.selectedIds).toEqual(["a"]);
  });

  it("handles MOVE_ITEM when dragging an app out of its folder onto the same page right before/after the folder", () => {
    const start = loadState([
      makePage(1, [makeApp("a"), makeFolder("f1", "Solo", [makeApp("b")]), makeApp("c")]),
    ]);

    const out = editorReducer(start, {
      type: "MOVE_ITEM",
      itemId: "b",
      target: { kind: "page", pageIndex: 1 },
    });
    expect(out.draft?.pages[0].items.map((i) => i.id)).toEqual(["a", "c", "b"]);
    expect(out.undoStack).toHaveLength(1);
  });

  it("returns unchanged state for MOVE_SELECTION_TO_PAGE when selected items are already top-level on target page", () => {
    const start = loadState([makePage(1, [makeApp("a"), makeApp("b")])]);
    const sel = editorReducer(start, { type: "SET_SELECTION", ids: ["a", "b"] });
    const next = editorReducer(sel, { type: "MOVE_SELECTION_TO_PAGE", pageIndex: 1 });
    expect(next.undoStack).toHaveLength(0);
    expect(next.draft).toEqual(start.draft);
  });

  it("clears previewingBackupId and stale missingBackupIds on UNDO, recomputes missingBackupIds on REDO, and clears previewingBackupId on manual edit", () => {
    const start = loadState([makePage(1, [makeApp("a"), makeApp("b")])]);
    const backupLayout: LayoutModel = {
      metrics: METRICS,
      dock: [],
      dockLocked: true,
      pages: [makePage(1, [makeApp("a"), makeApp("b"), makeApp("uninstalled-1")])],
    };

    const previewed = editorReducer(start, {
      type: "APPLY_DRAFT_SNAPSHOT",
      layout: backupLayout,
      previewingBackupId: "bkp-42",
      missingBackupIds: ["uninstalled-1"],
    });
    expect(previewed.previewingBackupId).toBe("bkp-42");
    expect(previewed.missingBackupIds).toEqual(["uninstalled-1"]);

    // Undo back to pre-preview layout clears both fields
    const undone = editorReducer(previewed, { type: "UNDO" });
    expect(undone.draft).toEqual(start.draft);
    expect(undone.previewingBackupId).toBeNull();
    expect(undone.missingBackupIds).toEqual([]);

    // Redo back into backup layout keeps previewingBackupId cleared and restores missingBackupIds
    const redone = editorReducer(undone, { type: "REDO" });
    expect(redone.draft).toEqual(backupLayout);
    expect(redone.previewingBackupId).toBeNull();
    expect(redone.missingBackupIds).toEqual(["uninstalled-1"]);

    // Manual edit on backup preview clears previewingBackupId while keeping still-present missingBackupIds
    const edited = editorReducer(previewed, {
      type: "MOVE_ITEM",
      itemId: "uninstalled-1",
      target: { kind: "page", pageIndex: 1, index: 0 },
    });
    expect(edited.previewingBackupId).toBeNull();
    expect(edited.missingBackupIds).toEqual(["uninstalled-1"]);
  });

  it("avoids colliding generated folder IDs with moved app IDs in CREATE_FOLDER_FROM_DROP and GROUP_SELECTION_INTO_FOLDER", () => {
    const start = loadState([
      makePage(1, [makeApp("folder-1"), makeApp("b"), makeApp("c")]),
    ]);

    const dropped = editorReducer(start, {
      type: "CREATE_FOLDER_FROM_DROP",
      sourceId: "folder-1",
      targetId: "b",
      folderId: "folder-1",
    });
    const dropFolder = dropped.draft?.pages[0].items[0] as FolderItem;
    expect(dropFolder.type).toBe("folder");
    expect(dropFolder.id).not.toBe("folder-1");
    expect(dropFolder.apps.map((app) => app.id)).toEqual(["b", "folder-1"]);

    const grouped = dispatchAll(start, [
      { type: "SET_SELECTION", ids: ["folder-1", "b"] },
      { type: "GROUP_SELECTION_INTO_FOLDER", folderId: "folder-1" },
    ]);
    const groupFolder = grouped.draft?.pages[0].items[0] as FolderItem;
    expect(groupFolder.type).toBe("folder");
    expect(groupFolder.id).not.toBe("folder-1");
    expect(groupFolder.apps.map((app) => app.id)).toEqual(["folder-1", "b"]);
  });
});
