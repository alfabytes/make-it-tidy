import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayoutDiff } from "../../state/diff";
import type { DeviceSummary } from "../../state/types";
import { TopBar } from "../TopBar";

afterEach(cleanup);

const DEVICE: DeviceSummary = {
  udid: "IPHONE-1",
  name: "My iPhone",
  productType: "iPhone16,1",
  productVersion: "18.2",
  connectionType: "USB",
  availableConnections: ["USB", "Network"],
};

function makeDiff(hasChanges: boolean): LayoutDiff {
  return {
    hasChanges,
    pagesBefore: 1,
    pagesAfter: 1,
    foldersBefore: 0,
    foldersAfter: 0,
    appsMoved: hasChanges ? 2 : 0,
    overCapacityPages: [],
    intermediateEmptyPages: [],
    canReorderPage: () => false,
    canRemovePage: () => false,
  };
}

describe("TopBar device switcher dirty confirmation", () => {
  it("prompts before discarding unsaved changes when switching transport", () => {
    const onSelectDevice = vi.fn();
    render(
      <TopBar
        devices={[DEVICE]}
        selectedDevice={DEVICE}
        selectedConnection="USB"
        onSelectDevice={onSelectDevice}
        onPull={vi.fn()}
        pulling={false}
        diff={makeDiff(true)}
        canUndo
        canRedo={false}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        enriching={false}
        enrichTotal={0}
        enrichError={null}
        previewingBackupLabel={null}
        onExitBackupPreview={vi.fn()}
        onOpenApply={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /My iPhone/i }));
    fireEvent.click(screen.getByRole("option", { name: /Wi-Fi/i }));

    expect(onSelectDevice).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Confirm device switch" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Confirm device switch" })).toBeNull();
    expect(onSelectDevice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /My iPhone/i }));
    fireEvent.click(screen.getByRole("option", { name: /Wi-Fi/i }));
    fireEvent.click(screen.getByRole("button", { name: "Discard & Switch" }));
    expect(onSelectDevice).toHaveBeenCalledTimes(1);
    expect(onSelectDevice).toHaveBeenCalledWith("IPHONE-1", "Network");
  });

  it("switches immediately when there are no unsaved changes", () => {
    const onSelectDevice = vi.fn();
    render(
      <TopBar
        devices={[DEVICE]}
        selectedDevice={DEVICE}
        selectedConnection="USB"
        onSelectDevice={onSelectDevice}
        onPull={vi.fn()}
        pulling={false}
        diff={makeDiff(false)}
        canUndo={false}
        canRedo={false}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        enriching={false}
        enrichTotal={0}
        enrichError={null}
        previewingBackupLabel={null}
        onExitBackupPreview={vi.fn()}
        onOpenApply={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /My iPhone/i }));
    fireEvent.click(screen.getByRole("option", { name: /Wi-Fi/i }));
    expect(onSelectDevice).toHaveBeenCalledTimes(1);
    expect(onSelectDevice).toHaveBeenCalledWith("IPHONE-1", "Network");
  });
});
