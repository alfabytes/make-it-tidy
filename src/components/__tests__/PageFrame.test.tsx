import { DndContext } from "@dnd-kit/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Dispatch } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { BridgeClient } from "../../lib/bridgeClient";
import type { EditorAction } from "../../state/editorReducer";
import type { AppItem, DeviceMetrics, FolderItem, PageModel } from "../../state/types";
import { AppTile } from "../AppTile";
import { FolderPopover } from "../FolderPopover";
import { FolderTile } from "../FolderTile";
import { PageFrame } from "../PageFrame";

afterEach(cleanup);

const METRICS: DeviceMetrics = {
  cols: 4,
  rows: 6,
  maxPages: 15,
  dockMax: 4,
  folderCols: 3,
  folderRows: 3,
  folderMaxPages: 15,
};

function makeApp(index: number): AppItem {
  return {
    type: "app",
    id: `com.example.app${index}`,
    bundleId: `com.example.app${index}`,
    displayName: `App ${index}`,
    isWebClip: false,
    iconModDate: null,
    rawKey: `com.example.app${index}`,
  };
}

function makeClient(): BridgeClient {
  return new BridgeClient({ port: 4321, token: "test-token" });
}

function renderPageFrame(
  page: PageModel,
  options?: {
    overCapacity?: { pageIndex: number; count: number; capacity: number };
    canReorderLeft?: boolean;
    canReorderRight?: boolean;
    canRemove?: boolean;
    dispatch?: Mock<Dispatch<EditorAction>>;
    onWidgetSlotsChange?: Mock<(pageIndex: number, slots: number) => void>;
  },
) {
  const dispatch = options?.dispatch ?? vi.fn<Dispatch<EditorAction>>();
  const client = makeClient();
  const utils = render(
    <DndContext>
      <PageFrame
        page={page}
        metrics={METRICS}
        overCapacity={options?.overCapacity}
        canReorderLeft={options?.canReorderLeft ?? true}
        canReorderRight={options?.canReorderRight ?? true}
        canRemove={options?.canRemove ?? true}
        udid="TEST-UDID"
        client={client}
        wallpaperUrl={null}
        wallpaperDim
        wallpaperBlur={false}
        metadata={{}}
        selectedIds={new Set()}
        missingIds={new Set()}
        onOpenFolder={vi.fn()}
        onSelectItem={vi.fn()}
        onWidgetSlotsChange={options?.onWidgetSlotsChange}
        dispatch={dispatch}
      />
    </DndContext>,
  );
  return { ...utils, dispatch };
}

describe("PageFrame", () => {
  it('renders "Widgets (8 slots reserved)" placeholder when reservedWidgetSlots === 8', () => {
    const page: PageModel = {
      index: 1,
      items: [makeApp(1), makeApp(2)],
      reservedWidgetSlots: 8,
      locked: false,
      originalWidgetPageIndex: 1,
    };

    renderPageFrame(page);

    expect(screen.getByText("Widgets (8 slots reserved)")).toBeTruthy();
    expect(screen.getByText("Widgets")).toBeTruthy();
    expect(screen.getByText("8")).toBeTruthy();
    expect(screen.getByText("16 app slots")).toBeTruthy();
  });

  it("disables page reorder and delete buttons when pinned", () => {
    const page: PageModel = {
      index: 2,
      items: [],
      reservedWidgetSlots: 4,
      locked: false,
      originalWidgetPageIndex: 2,
    };

    renderPageFrame(page, {
      canReorderLeft: false,
      canReorderRight: false,
      canRemove: false,
    });

    const moveLeft = screen.getByRole("button", { name: "Move Page 2 left" }) as HTMLButtonElement;
    const moveRight = screen.getByRole("button", { name: "Move Page 2 right" }) as HTMLButtonElement;
    const delBtn = screen.getByRole("button", { name: "Delete Page 2" }) as HTMLButtonElement;

    expect(moveLeft.disabled).toBe(true);
    expect(moveRight.disabled).toBe(true);
    expect(delBtn.disabled).toBe(true);
  });

  it('displays red overflow banner ("18 / 16 slots") and dispatches SPILL_OVERFLOW on click', () => {
    const page: PageModel = {
      index: 1,
      items: Array.from({ length: 18 }, (_, i) => makeApp(i + 1)),
      reservedWidgetSlots: 8,
      locked: false,
      originalWidgetPageIndex: 1,
    };

    const { dispatch } = renderPageFrame(page, {
      overCapacity: { pageIndex: 1, count: 18, capacity: 16 },
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("18 / 16 slots");

    const spillBtn = screen.getByRole("button", { name: "Spill overflow" });
    fireEvent.click(spillBtn);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SPILL_OVERFLOW",
      pageIndex: 1,
    });
  });

  it("disables editing controls when page.locked === true while keeping lock toggle clickable", () => {
    const page: PageModel = {
      index: 1,
      items: Array.from({ length: 18 }, (_, i) => makeApp(i + 1)),
      reservedWidgetSlots: 8,
      locked: true,
      originalWidgetPageIndex: 1,
    };

    const { dispatch } = renderPageFrame(page, {
      overCapacity: { pageIndex: 1, count: 18, capacity: 16 },
      canReorderLeft: true,
      canReorderRight: true,
      canRemove: true,
    });

    const decBtn = screen.getByRole("button", {
      name: "Decrease widget slots on Page 1",
    }) as HTMLButtonElement;
    const incBtn = screen.getByRole("button", {
      name: "Increase widget slots on Page 1",
    }) as HTMLButtonElement;
    const moveLeft = screen.getByRole("button", { name: "Move Page 1 left" }) as HTMLButtonElement;
    const moveRight = screen.getByRole("button", { name: "Move Page 1 right" }) as HTMLButtonElement;
    const delBtn = screen.getByRole("button", { name: "Delete Page 1" }) as HTMLButtonElement;
    const spillBtn = screen.getByRole("button", { name: "Spill overflow" }) as HTMLButtonElement;
    const lockBtn = screen.getByRole("button", { name: "Unlock Page 1" }) as HTMLButtonElement;

    expect(decBtn.disabled).toBe(true);
    expect(incBtn.disabled).toBe(true);
    expect(moveLeft.disabled).toBe(true);
    expect(moveRight.disabled).toBe(true);
    expect(delBtn.disabled).toBe(true);
    expect(spillBtn.disabled).toBe(true);
    expect(lockBtn.disabled).toBe(false);

    fireEvent.click(lockBtn);
    expect(dispatch).toHaveBeenCalledWith({
      type: "TOGGLE_PAGE_LOCK",
      pageIndex: 1,
    });
  });

  it("dispatches SET_WIDGET_SLOTS and calls onWidgetSlotsChange from stepper", () => {
    const onWidgetSlotsChange = vi.fn<(pageIndex: number, slots: number) => void>();
    const page: PageModel = {
      index: 1,
      items: [makeApp(1)],
      reservedWidgetSlots: 4,
      locked: false,
      originalWidgetPageIndex: 1,
    };

    const { dispatch } = renderPageFrame(page, { onWidgetSlotsChange });

    fireEvent.click(screen.getByRole("button", { name: "Increase widget slots on Page 1" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_WIDGET_SLOTS",
      pageIndex: 1,
      slots: 5,
    });
    expect(onWidgetSlotsChange).toHaveBeenCalledWith(1, 5);
  });
});

describe("FolderPopover", () => {
  it("reverts inline rename on Escape without dispatching RENAME_FOLDER or closing popover", () => {
    const dispatch = vi.fn<Dispatch<EditorAction>>();
    const onClose = vi.fn<() => void>();
    const folder: FolderItem = {
      type: "folder",
      id: "folder-1",
      displayName: "Utilities",
      apps: [makeApp(1), makeApp(2)],
    };

    render(
      <DndContext>
        <FolderPopover
          folder={folder}
          locked={false}
          metrics={METRICS}
          parentLabel="Page 1"
          otherUnlockedFolders={[]}
          udid="TEST-UDID"
          client={makeClient()}
          metadata={{}}
          selectedIds={new Set()}
          missingIds={new Set()}
          onClose={onClose}
          onSelectItem={vi.fn()}
          dispatch={dispatch}
        />
      </DndContext>,
    );

    const input = screen.getByLabelText("Folder name") as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "Unsaved Name" } });
    expect(input.value).toBe("Unsaved Name");

    fireEvent.keyDown(input, { key: "Escape" });

    expect(input.value).toBe("Utilities");
    expect(document.activeElement).not.toBe(input);
    expect(dispatch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Pressing Escape when the input is not focused closes the popover
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("FolderTile", () => {
  it("renders preview grid and icon slice from metrics.folderCols × metrics.folderRows", () => {
    const folder: FolderItem = {
      type: "folder",
      id: "folder-1",
      displayName: "Tools",
      apps: Array.from({ length: 6 }, (_, i) => makeApp(i + 1)),
    };
    const customMetrics: DeviceMetrics = {
      ...METRICS,
      folderCols: 2,
      folderRows: 2,
    };

    const { container } = render(
      <DndContext>
        <FolderTile
          folder={folder}
          metrics={customMetrics}
          udid="TEST-UDID"
          client={makeClient()}
          metadata={{}}
          container="page"
          onOpen={vi.fn()}
        />
      </DndContext>,
    );

    const previewImgs = container.querySelectorAll("img");
    expect(previewImgs.length).toBe(4);
    const gridEl = previewImgs[0].parentElement as HTMLElement;
    expect(gridEl.style.gridTemplateColumns).toMatch(/^repeat\(2, minmax\(0(?:px)?, 1fr\)\)$/);
    expect(gridEl.style.gridTemplateRows).toMatch(/^repeat\(2, minmax\(0(?:px)?, 1fr\)\)$/);
  });
});

describe("AppTile icon recovery", () => {
  it("recovers from an initial image load error when iconRevision changes", () => {
    const client = makeClient();
    const item = makeApp(1);

    const { rerender } = render(
      <DndContext>
        <AppTile
          item={item}
          udid="TEST-UDID"
          client={client}
          iconRevision={0}
          container="page"
          pageIndex={1}
        />
      </DndContext>,
    );

    const initialImg = screen.getByRole("img", { name: "App 1" }) as HTMLImageElement;
    expect(initialImg.getAttribute("src")).toContain("&v=0");
    fireEvent.error(initialImg);

    // Falls back to monogram div after load error.
    expect(screen.getByText("A1")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();

    // Once iconRevision bumps after enrichment, it retries with the new versioned URL.
    rerender(
      <DndContext>
        <AppTile
          item={item}
          udid="TEST-UDID"
          client={client}
          iconRevision={1}
          container="page"
          pageIndex={1}
        />
      </DndContext>,
    );

    const retriedImg = screen.getByRole("img", { name: "App 1" }) as HTMLImageElement;
    expect(retriedImg.getAttribute("src")).toContain("&v=1");
  });
});
