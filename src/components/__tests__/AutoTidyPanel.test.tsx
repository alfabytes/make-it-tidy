import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient } from "../../lib/bridgeClient";
import type { LayoutModel } from "../../state/types";
import { AutoTidyPanel } from "../AutoTidyPanel";

afterEach(cleanup);

const LAYOUT: LayoutModel = {
  metrics: {
    cols: 4,
    rows: 6,
    maxPages: 15,
    dockMax: 4,
    folderCols: 3,
    folderRows: 3,
    folderMaxPages: 15,
  },
  dock: [],
  dockLocked: true,
  pages: [
    {
      index: 1,
      items: [],
      reservedWidgetSlots: 0,
      locked: false,
      originalWidgetPageIndex: null,
    },
  ],
};

function renderPanel() {
  return render(
    <AutoTidyPanel
      layout={LAYOUT}
      metadata={{}}
      udid="TEST-UDID"
      client={new BridgeClient({ port: 4321, token: "test-token" })}
      enriching={false}
      onPreviewApplied={vi.fn()}
      onToggleDockLock={vi.fn()}
      onTogglePageLock={vi.fn()}
      onSetWidgetPagesLocked={vi.fn()}
      onError={vi.fn()}
    />,
  );
}

describe("AutoTidyPanel option visibility", () => {
  it("shows only controls consumed by tidy.py for each mode and sub-option", () => {
    renderPanel();

    // Category (default): category controls + sort inside folders, no merge duplicates, no multicolor.
    expect(screen.getByText("Single apps")).toBeTruthy();
    expect(screen.getByText("Min folder size")).toBeTruthy();
    expect(screen.getByText("Sort inside folders")).toBeTruthy();
    expect(screen.queryByText("Merge duplicate folders")).toBeNull();
    expect(screen.queryByText("Keep Multicolor folder")).toBeNull();

    // Color (Folders): keep multicolor + sort inside folders only.
    fireEvent.click(screen.getByRole("button", { name: /Color \(Folders\)/i }));
    expect(screen.getByText("Keep Multicolor folder")).toBeTruthy();
    expect(screen.getByText("Sort inside folders")).toBeTruthy();
    expect(screen.queryByText("Single apps")).toBeNull();
    expect(screen.queryByText("Min folder size")).toBeNull();
    expect(screen.queryByText("Merge duplicate folders")).toBeNull();

    // Alphabetical (both Flat and Letter folders): hide sortInsideFolder and folder-sizing controls.
    fireEvent.click(screen.getByRole("button", { name: /Alphabetical/i }));
    fireEvent.click(screen.getByRole("button", { name: "Letter folders" }));
    expect(screen.queryByText("Sort inside folders")).toBeNull();
    expect(screen.queryByText("Single apps")).toBeNull();
    expect(screen.queryByText("Min folder size")).toBeNull();
    expect(screen.queryByText("Merge duplicate folders")).toBeNull();
    expect(screen.queryByText("Keep Multicolor folder")).toBeNull();

    // Apple vs. Third-Party -> By Category shows category controls, no merge duplicates.
    fireEvent.click(screen.getByRole("button", { name: /Apple vs\. Third-Party/i }));
    expect(screen.getByText("Single apps")).toBeTruthy();
    expect(screen.getByText("Min folder size")).toBeTruthy();
    expect(screen.getByText("Sort inside folders")).toBeTruthy();
    expect(screen.queryByText("Merge duplicate folders")).toBeNull();

    // Apple vs. Third-Party -> A–Z hides category controls, keeps sort inside folders (for Apple folder).
    const azButtons = screen.getAllByRole("button", { name: "A–Z" });
    fireEvent.click(azButtons[0]);
    expect(screen.queryByText("Single apps")).toBeNull();
    expect(screen.queryByText("Min folder size")).toBeNull();
    expect(screen.getByText("Sort inside folders")).toBeTruthy();
    expect(screen.queryByText("Merge duplicate folders")).toBeNull();

    // Loose Apps Only -> Category shows merge duplicates + category controls + sort inside folders.
    fireEvent.click(screen.getByRole("button", { name: /Loose Apps Only/i }));
    expect(screen.getByText("Merge duplicate folders")).toBeTruthy();
    expect(screen.getByText("Single apps")).toBeTruthy();
    expect(screen.getByText("Min folder size")).toBeTruthy();
    expect(screen.getByText("Sort inside folders")).toBeTruthy();
    expect(screen.queryByText("Keep Multicolor folder")).toBeNull();

    // Loose Apps Only -> Color shows Keep Multicolor folder + merge duplicates + sort, hides category controls.
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    expect(screen.getByText("Keep Multicolor folder")).toBeTruthy();
    expect(screen.getByText("Merge duplicate folders")).toBeTruthy();
    expect(screen.getByText("Sort inside folders")).toBeTruthy();
    expect(screen.queryByText("Single apps")).toBeNull();
    expect(screen.queryByText("Min folder size")).toBeNull();
  });

  it("includes Skip Apple default apps guardrail (on by default) and sends excludeAppleApps in previewTidy", async () => {
    const client = new BridgeClient({ port: 4321, token: "test-token" });
    const previewSpy = vi.spyOn(client, "previewTidy").mockResolvedValue(LAYOUT);
    const onPreviewApplied = vi.fn();

    render(
      <AutoTidyPanel
        layout={LAYOUT}
        metadata={{}}
        udid="TEST-UDID"
        client={client}
        enriching={false}
        onPreviewApplied={onPreviewApplied}
        onToggleDockLock={vi.fn()}
        onTogglePageLock={vi.fn()}
        onSetWidgetPagesLocked={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const toggle = screen.getByLabelText(/Skip Apple default apps/i) as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Preview Auto-Tidy/i }));
    await waitFor(() => {
      expect(onPreviewApplied).toHaveBeenCalledTimes(1);
      expect((screen.getByRole("button", { name: /Preview Auto-Tidy/i }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect(previewSpy.mock.calls[0][3].excludeAppleApps).toBe(true);

    // Unchecking disables excludeAppleApps.
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Preview Auto-Tidy/i }));
    await waitFor(() => {
      expect(onPreviewApplied).toHaveBeenCalledTimes(2);
      expect((screen.getByRole("button", { name: /Preview Auto-Tidy/i }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect(previewSpy.mock.calls[1][3].excludeAppleApps).toBe(false);

    // Switching to Apple vs. Third-Party disables the toggle and sends excludeAppleApps: false.
    fireEvent.click(toggle); // back to checked
    fireEvent.click(screen.getByRole("button", { name: /Apple vs\. Third-Party/i }));
    expect(toggle.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Preview Auto-Tidy/i }));
    await waitFor(() => {
      expect(onPreviewApplied).toHaveBeenCalledTimes(3);
      expect((screen.getByRole("button", { name: /Preview Auto-Tidy/i }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect(previewSpy.mock.calls[2][3].excludeAppleApps).toBe(false);
  });
});
