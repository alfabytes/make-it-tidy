import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BridgeClient } from "../../lib/bridgeClient";
import type {
  ApplyResponse,
  AppItem,
  BackupMeta,
  DeviceMetrics,
  LayoutModel,
  PreviewApplyResponse,
} from "../../state/types";
import { ApplyModal } from "../ApplyModal";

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

function makeApp(id: string, name: string): AppItem {
  return {
    type: "app",
    id,
    bundleId: id,
    displayName: name,
    isWebClip: false,
    iconModDate: null,
    rawKey: id,
  };
}

function makeLayout(apps: AppItem[]): LayoutModel {
  return {
    metrics: METRICS,
    dock: [makeApp("com.apple.mobilephone", "Phone")],
    dockLocked: true,
    pages: [
      {
        index: 1,
        items: apps,
        reservedWidgetSlots: 8,
        locked: false,
        originalWidgetPageIndex: 1,
      },
    ],
  };
}

function makeMockClient(overrides?: Partial<BridgeClient>): BridgeClient {
  return {
    previewApply: vi.fn(),
    applyLayout: vi.fn(),
    previewRestore: vi.fn(),
    restoreBackup: vi.fn(),
    ...overrides,
  } as unknown as BridgeClient;
}

describe("ApplyModal", () => {
  const draftLayout = makeLayout([
    makeApp("com.example.alpha", "Alpha"),
    makeApp("com.example.beta", "Beta"),
  ]);

  it('displays "Live Changes Reconciled" when delta has added or dropped IDs', async () => {
    const reconciledLayout = makeLayout([
      makeApp("com.example.alpha", "Alpha"),
      makeApp("com.example.gamma", "Gamma"),
    ]);
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout,
      delta: {
        addedIds: ["com.example.gamma"],
        droppedIds: ["com.example.beta"],
      },
      validation: { ok: true, errors: [], warnings: [] },
      appLibraryOnlyIds: [],
    };
    const client = makeMockClient({
      previewApply: vi.fn().mockResolvedValue(preview),
    });

    render(
      <ApplyModal
        mode="apply"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        connectionType="USB"
        onClose={vi.fn()}
        onSuccessReload={vi.fn()}
      />,
    );

    const block = await screen.findByTestId("live-changes-reconciled");
    expect(block.textContent).toContain("Live Changes Reconciled");
    expect(block.textContent).toContain("Gamma");
    expect(block.textContent).toContain("Beta");
    expect(screen.getByText("Page 1: 8 widget slots preserved")).toBeTruthy();
    expect(screen.getByText("Locked: Dock")).toBeTruthy();
  });

  it("renders App Library warning banner when validation.warnings is non-empty while allowing confirm", async () => {
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout: draftLayout,
      delta: { addedIds: [], droppedIds: [] },
      validation: {
        ok: true,
        errors: [],
        warnings: ["1 App Library-only app will be kept in App Library."],
      },
      appLibraryOnlyIds: ["com.example.hidden"],
    };
    const client = makeMockClient({
      previewApply: vi.fn().mockResolvedValue(preview),
    });

    render(
      <ApplyModal
        mode="apply"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        connectionType="USB"
        onClose={vi.fn()}
        onSuccessReload={vi.fn()}
      />,
    );

    const warningBanner = await screen.findByTestId("validation-warnings-banner");
    expect(warningBanner.textContent).toContain(
      "1 App Library-only app will be kept in App Library.",
    );

    const confirmBtn = screen.getByRole("button", {
      name: "Confirm & Apply",
    }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);
  });

  it("disables Confirm when validation.ok === false and lists errors", async () => {
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout: draftLayout,
      delta: { addedIds: [], droppedIds: [] },
      validation: {
        ok: false,
        errors: ["Page 1 exceeds available slot capacity (18/16)."],
        warnings: [],
      },
      appLibraryOnlyIds: [],
    };
    const client = makeMockClient({
      previewApply: vi.fn().mockResolvedValue(preview),
    });

    render(
      <ApplyModal
        mode="apply"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        connectionType="USB"
        onClose={vi.fn()}
        onSuccessReload={vi.fn()}
      />,
    );

    expect(
      await screen.findByText("Page 1 exceeds available slot capacity (18/16)."),
    ).toBeTruthy();

    const confirmBtn = screen.getByRole("button", {
      name: "Confirm & Apply",
    }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
  });

  it("renders 1-Click Rollback calling client.restoreBackup(udid, backupId) when applyLayout returns verified: false", async () => {
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout: draftLayout,
      delta: { addedIds: [], droppedIds: [] },
      validation: { ok: true, errors: [], warnings: [] },
      appLibraryOnlyIds: [],
    };
    const failedApply: ApplyResponse = {
      verified: false,
      timedOutWrite: false,
      backupId: "20261228T150000Z-pre-apply",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: "SpringBoard dropped 1 folder during reload.",
    };
    const rollbackResult: ApplyResponse = {
      verified: true,
      timedOutWrite: false,
      backupId: "20261228T150000Z-pre-apply",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: null,
    };
    const restoreBackup = vi.fn().mockResolvedValue(rollbackResult);
    const onMismatch = vi.fn();
    const client = makeMockClient({
      previewApply: vi.fn().mockResolvedValue(preview),
      applyLayout: vi.fn().mockResolvedValue(failedApply),
      restoreBackup,
    });

    render(
      <ApplyModal
        mode="apply"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        connectionType="USB"
        onClose={vi.fn()}
        onSuccessReload={vi.fn()}
        onMismatch={onMismatch}
      />,
    );

    const confirmBtn = await screen.findByRole("button", { name: "Confirm & Apply" });
    fireEvent.click(confirmBtn);

    expect(await screen.findByText("Readback verification mismatch")).toBeTruthy();
    expect(screen.getByText("SpringBoard dropped 1 folder during reload.")).toBeTruthy();
    expect(onMismatch).toHaveBeenCalledTimes(1);
    expect(onMismatch).toHaveBeenCalledWith(failedApply);

    const rollbackBtn = screen.getByRole("button", { name: "1-Click Rollback" });
    fireEvent.click(rollbackBtn);

    await waitFor(() => {
      expect(restoreBackup).toHaveBeenCalledTimes(1);
      expect(restoreBackup).toHaveBeenCalledWith(
        "IPHONE-1",
        "20261228T150000Z-pre-apply",
        "USB",
      );
    });
    expect(await screen.findByText("Rolled Back & Verified")).toBeTruthy();
  });

  it("keeps 1-Click Rollback visible and retryable when rollback throws", async () => {
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout: draftLayout,
      delta: { addedIds: [], droppedIds: [] },
      validation: { ok: true, errors: [], warnings: [] },
      appLibraryOnlyIds: [],
    };
    const failedApply: ApplyResponse = {
      verified: false,
      timedOutWrite: false,
      backupId: "20261228T151000Z-pre-apply",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: "SpringBoard dropped 1 folder during reload.",
    };
    const rollbackOk: ApplyResponse = {
      verified: true,
      timedOutWrite: false,
      backupId: "20261228T151000Z-pre-apply",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: null,
    };
    const onMismatch = vi.fn();
    const restoreBackup = vi
      .fn()
      .mockRejectedValueOnce(new Error("USB cable disconnected"))
      .mockResolvedValueOnce(rollbackOk);
    const client = makeMockClient({
      previewApply: vi.fn().mockResolvedValue(preview),
      applyLayout: vi.fn().mockResolvedValue(failedApply),
      restoreBackup,
    });

    render(
      <ApplyModal
        mode="apply"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        connectionType="USB"
        onClose={vi.fn()}
        onSuccessReload={vi.fn()}
        onMismatch={onMismatch}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Apply" }));
    expect(await screen.findByText("Readback verification mismatch")).toBeTruthy();
    expect(onMismatch).toHaveBeenCalledWith(failedApply);

    fireEvent.click(screen.getByRole("button", { name: "1-Click Rollback" }));

    expect(await screen.findByText(/USB cable disconnected/)).toBeTruthy();
    expect(screen.getByText("Readback verification mismatch")).toBeTruthy();
    expect(screen.getByText(/20261228T151000Z-pre-apply/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "1-Click Rollback" }));
    await waitFor(() => {
      expect(restoreBackup).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText("Rolled Back & Verified")).toBeTruthy();
  });

  it("shows timedOutWrite note on verified success and calls previewRestore/restoreBackup in restore mode", async () => {
    const backup: BackupMeta = {
      id: "bkp-initial-1",
      udid: "IPHONE-1",
      createdAt: "2026-12-28T10:00:00Z",
      reason: "initial",
      label: "Before tidy",
      pageCount: 1,
      folderCount: 0,
      appCount: 3,
    };
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout: draftLayout,
      delta: { addedIds: [], droppedIds: [] },
      validation: { ok: true, errors: [], warnings: [] },
      appLibraryOnlyIds: [],
    };
    const restoreRes: ApplyResponse = {
      verified: true,
      timedOutWrite: true,
      backupId: "bkp-pre-restore-2",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: null,
    };
    const previewRestore = vi.fn().mockResolvedValue(preview);
    const restoreBackup = vi.fn().mockResolvedValue(restoreRes);
    const onSuccessReload = vi.fn();
    const client = makeMockClient({ previewRestore, restoreBackup });

    render(
      <ApplyModal
        mode="restore"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        backup={backup}
        connectionType="Network"
        onClose={vi.fn()}
        onSuccessReload={onSuccessReload}
      />,
    );

    const confirmBtn = await screen.findByRole("button", { name: "Confirm & Restore" });
    expect(previewRestore).toHaveBeenCalledWith("IPHONE-1", "bkp-initial-1", "Network");
    expect(screen.queryByText(/Locked:/)).toBeNull();

    fireEvent.click(confirmBtn);
    expect(await screen.findByText("Backup Restored & Verified")).toBeTruthy();
    expect(
      screen.getByText(/SpringBoard timed out replying to the write request/i),
    ).toBeTruthy();
    expect(restoreBackup).toHaveBeenCalledWith("IPHONE-1", "bkp-initial-1", "Network");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onSuccessReload).toHaveBeenCalledWith(draftLayout);
  });

  it("preserves original pre-apply backupId when a rollback attempt returns verified: false", async () => {
    const preview: PreviewApplyResponse = {
      liveLayout: draftLayout,
      reconciledLayout: draftLayout,
      delta: { addedIds: [], droppedIds: [] },
      validation: { ok: true, errors: [], warnings: [] },
      appLibraryOnlyIds: [],
    };
    const failedApply: ApplyResponse = {
      verified: false,
      timedOutWrite: false,
      backupId: "pre-apply-001",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: "Initial apply mismatch.",
    };
    const failedRollback: ApplyResponse = {
      verified: false,
      timedOutWrite: false,
      backupId: "pre-apply-broken",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: "Rollback readback still mismatched.",
    };
    const recoveredRollback: ApplyResponse = {
      verified: true,
      timedOutWrite: false,
      backupId: "pre-apply-final",
      delta: { addedIds: [], droppedIds: [] },
      readbackLayout: draftLayout,
      mismatchReason: null,
    };
    const restoreBackup = vi
      .fn()
      .mockResolvedValueOnce(failedRollback)
      .mockResolvedValueOnce(recoveredRollback);
    const client = makeMockClient({
      previewApply: vi.fn().mockResolvedValue(preview),
      applyLayout: vi.fn().mockResolvedValue(failedApply),
      restoreBackup,
    });

    render(
      <ApplyModal
        mode="apply"
        udid="IPHONE-1"
        client={client}
        draftLayout={draftLayout}
        connectionType="USB"
        onClose={vi.fn()}
        onSuccessReload={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Apply" }));
    expect(await screen.findByText(/Pre-apply backup: pre-apply-001/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "1-Click Rollback" }));
    expect(await screen.findByText("Rollback readback still mismatched.")).toBeTruthy();
    expect(screen.getByText(/Pre-apply backup: pre-apply-001/)).toBeTruthy();
    expect(screen.queryByText(/pre-apply-broken/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "1-Click Rollback" }));
    await waitFor(() => {
      expect(restoreBackup).toHaveBeenCalledTimes(2);
    });
    expect(restoreBackup).toHaveBeenNthCalledWith(1, "IPHONE-1", "pre-apply-001", "USB");
    expect(restoreBackup).toHaveBeenNthCalledWith(2, "IPHONE-1", "pre-apply-001", "USB");
    expect(await screen.findByText("Rolled Back & Verified")).toBeTruthy();
  });
});
