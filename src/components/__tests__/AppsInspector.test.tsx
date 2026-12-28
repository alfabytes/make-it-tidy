import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient } from "../../lib/bridgeClient";
import type { LayoutModel } from "../../state/types";
import { AppsInspector } from "../AppsInspector";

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
      items: [
        {
          type: "app",
          id: "com.example.alpha",
          bundleId: "com.example.alpha",
          displayName: "Alpha",
          isWebClip: false,
          iconModDate: "2026-12-01",
          rawKey: "com.example.alpha",
        },
      ],
      reservedWidgetSlots: 0,
      locked: false,
      originalWidgetPageIndex: null,
    },
  ],
};

describe("AppsInspector AppRowIcon recovery", () => {
  it("retries icon load when iconRevision increments after an initial error", () => {
    const client = new BridgeClient({ port: 4321, token: "test-token" });
    const { container, rerender } = render(
      <AppsInspector
        layout={LAYOUT}
        metadata={{}}
        udid="TEST-UDID"
        client={client}
        iconRevision={0}
        storefront="id"
        onStorefrontChange={vi.fn()}
        onMetadataUpdate={vi.fn()}
        onReenrichItem={vi.fn().mockResolvedValue(undefined)}
        onError={vi.fn()}
      />,
    );

    const img = container.querySelector("img") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toContain("&v=2026-12-01-0");
    fireEvent.error(img);

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("A")).toBeTruthy();

    rerender(
      <AppsInspector
        layout={LAYOUT}
        metadata={{}}
        udid="TEST-UDID"
        client={client}
        iconRevision={1}
        storefront="id"
        onStorefrontChange={vi.fn()}
        onMetadataUpdate={vi.fn()}
        onReenrichItem={vi.fn().mockResolvedValue(undefined)}
        onError={vi.fn()}
      />,
    );

    const retried = container.querySelector("img") as HTMLImageElement;
    expect(retried).toBeTruthy();
    expect(retried.getAttribute("src")).toContain("&v=2026-12-01-1");
  });
});
