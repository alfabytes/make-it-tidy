import {
  AlertTriangle,
  ArchiveRestore,
  Check,
  ChevronDown,
  LayoutGrid,
  Loader2,
  Redo2,
  RefreshCw,
  Undo2,
  Upload,
  Wifi,
  Usb,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LayoutDiff } from "../state/diff";
import type { ConnectionType, DeviceSummary } from "../state/types";

export interface TopBarProps {
  devices: DeviceSummary[];
  selectedDevice: DeviceSummary | null;
  selectedConnection: ConnectionType | null;
  onSelectDevice: (udid: string, connectionType: ConnectionType) => void;
  onPull: () => void;
  pulling: boolean;
  diff: LayoutDiff;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  enriching: boolean;
  enrichTotal: number;
  enrichError: string | null;
  previewingBackupLabel: string | null;
  onExitBackupPreview: () => void;
  onOpenApply: () => void;
}

function formatApplyDisabledReason(diff: LayoutDiff): string | null {
  if (diff.overCapacityPages.length > 0) {
    const first = diff.overCapacityPages[0];
    if (first.pageIndex === 0) {
      return `Dock exceeds max capacity (${first.count}/${first.capacity}). Move an item off the Dock first.`;
    }
    return `Page ${first.pageIndex} exceeds slot capacity (${first.count}/${first.capacity}). Spill or move overflow items first.`;
  }
  if (diff.intermediateEmptyPages.length > 0) {
    const list = diff.intermediateEmptyPages.map((p) => `Page ${p}`).join(", ");
    return `Empty intermediate ${diff.intermediateEmptyPages.length === 1 ? "page" : "pages"}: ${list}. Remove or fill before applying.`;
  }
  if (!diff.hasChanges) {
    return "No layout changes to apply.";
  }
  return null;
}

function normalizeConnection(raw: string): ConnectionType {
  return raw === "Network" ? "Network" : "USB";
}

export function TopBar({
  devices,
  selectedDevice,
  selectedConnection,
  onSelectDevice,
  onPull,
  pulling,
  diff,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  enriching,
  enrichTotal,
  enrichError,
  previewingBackupLabel,
  onExitBackupPreview,
  onOpenApply,
}: TopBarProps) {
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const [confirmPullOpen, setConfirmPullOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{
    udid: string;
    name: string;
    connectionType: ConnectionType;
  } | null>(null);
  const deviceMenuRef = useRef<HTMLDivElement | null>(null);
  const pullConfirmRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!deviceMenuOpen && !confirmPullOpen && !pendingSwitch) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        (deviceMenuOpen || pendingSwitch) &&
        deviceMenuRef.current &&
        !deviceMenuRef.current.contains(target)
      ) {
        setDeviceMenuOpen(false);
        setPendingSwitch(null);
      }
      if (confirmPullOpen && pullConfirmRef.current && !pullConfirmRef.current.contains(target)) {
        setConfirmPullOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => window.removeEventListener("mousedown", handlePointerDown);
  }, [deviceMenuOpen, confirmPullOpen, pendingSwitch]);

  const applyDisabledReason = formatApplyDisabledReason(diff);
  const applyDisabled = applyDisabledReason !== null;

  const deviceOptions: Array<{
    udid: string;
    name: string;
    productVersion: string;
    connectionType: ConnectionType;
  }> = [];
  for (const device of devices) {
    const connections =
      device.availableConnections.length > 0
        ? Array.from(new Set(device.availableConnections.map(normalizeConnection)))
        : [device.connectionType];
    for (const conn of connections) {
      deviceOptions.push({
        udid: device.udid,
        name: device.name,
        productVersion: device.productVersion,
        connectionType: conn,
      });
    }
  }
  const hasMultipleOptions = deviceOptions.length > 1;
  const activeConnection: ConnectionType =
    selectedConnection ?? selectedDevice?.connectionType ?? "USB";

  const changeSummaryLabel = !diff.hasChanges
    ? null
    : diff.appsMoved > 0
      ? `${diff.appsMoved} ${diff.appsMoved === 1 ? "app" : "apps"} moved`
      : "Layout order/names updated";

  return (
    <header className="relative z-40 shrink-0 border-b border-white/[0.08] bg-neutral-950/85 backdrop-blur-2xl">
      <div className="flex h-13 items-center justify-between gap-3 px-4">
        {/* Left: Brand + Device Pill */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-500/15 text-sky-300">
              <LayoutGrid className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-white">
              Make It Tidy
            </span>
          </div>

          {selectedDevice && (
            <div ref={deviceMenuRef} className="relative min-w-0">
              <button
                type="button"
                onClick={() => {
                  if (hasMultipleOptions) {
                    setPendingSwitch(null);
                    setDeviceMenuOpen((v) => !v);
                  }
                }}
                aria-haspopup={hasMultipleOptions ? "listbox" : undefined}
                aria-expanded={hasMultipleOptions ? deviceMenuOpen : undefined}
                className={[
                  "inline-flex max-w-[340px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-3 py-1 text-xs text-neutral-200 transition",
                  hasMultipleOptions ? "cursor-pointer hover:bg-white/[0.09]" : "cursor-default",
                ].join(" ")}
              >
                <span
                  aria-hidden="true"
                  className={[
                    "h-2 w-2 shrink-0 rounded-full",
                    activeConnection === "USB"
                      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]"
                      : "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.75)]",
                  ].join(" ")}
                />
                <span className="truncate font-medium text-white">{selectedDevice.name}</span>
                <span className="shrink-0 text-neutral-500">·</span>
                <span className="shrink-0 tabular-nums text-neutral-300">
                  iOS {selectedDevice.productVersion}
                </span>
                <span className="shrink-0 text-neutral-500">·</span>
                <span className="inline-flex shrink-0 items-center gap-1 text-neutral-300">
                  {activeConnection === "USB" ? (
                    <Usb className="h-3 w-3 text-emerald-300" />
                  ) : (
                    <Wifi className="h-3 w-3 text-sky-300" />
                  )}
                  {activeConnection === "Network" ? "Wi-Fi" : "USB"}
                </span>
                {hasMultipleOptions && (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                )}
              </button>

              {deviceMenuOpen && hasMultipleOptions && (
                <div
                  role="listbox"
                  aria-label="Select device and transport"
                  className="absolute left-0 top-full mt-1.5 w-72 overflow-hidden rounded-2xl border border-white/12 bg-neutral-950/95 p-1.5 shadow-2xl backdrop-blur-2xl"
                >
                  {deviceOptions.map((opt) => {
                    const isSelected =
                      opt.udid === selectedDevice.udid && opt.connectionType === activeConnection;
                    return (
                      <button
                        key={`${opt.udid}:${opt.connectionType}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          setDeviceMenuOpen(false);
                          if (!isSelected) {
                            if (diff.hasChanges) {
                              setPendingSwitch({
                                udid: opt.udid,
                                name: opt.name,
                                connectionType: opt.connectionType,
                              });
                            } else {
                              onSelectDevice(opt.udid, opt.connectionType);
                            }
                          }
                        }}
                        className={[
                          "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition",
                          isSelected
                            ? "bg-sky-500/20 text-white"
                            : "text-neutral-300 hover:bg-white/[0.06] hover:text-white",
                        ].join(" ")}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{opt.name}</div>
                          <div className="mt-0.5 text-[11px] text-neutral-400 tabular-nums">
                            iOS {opt.productVersion} ·{" "}
                            {opt.connectionType === "Network" ? "Wi-Fi" : "USB"}
                          </div>
                        </div>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-sky-300" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {pendingSwitch && (
                <div
                  role="dialog"
                  aria-label="Confirm device switch"
                  className="absolute left-0 top-full mt-2 w-72 rounded-2xl border border-amber-400/30 bg-neutral-950/95 p-3.5 shadow-2xl backdrop-blur-2xl"
                >
                  <p className="text-xs leading-relaxed text-neutral-200">
                    Discard unsaved changes and switch to{" "}
                    <strong className="font-semibold text-white">
                      {pendingSwitch.name}
                    </strong>{" "}
                    ({pendingSwitch.connectionType === "Network" ? "Wi-Fi" : "USB"})?
                  </p>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingSwitch(null)}
                      className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] font-medium text-neutral-300 transition hover:bg-white/10"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = pendingSwitch;
                        setPendingSwitch(null);
                        onSelectDevice(target.udid, target.connectionType);
                      }}
                      className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition hover:bg-amber-500/30"
                    >
                      Discard & Switch
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {enriching && (
            <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span className="tabular-nums">
                {enrichTotal > 0 ? `Enriching ${enrichTotal} apps…` : "Categorizing apps…"}
              </span>
            </div>
          )}

          {!enriching && enrichError && (
            <div
              title={enrichError}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-200"
            >
              <AlertTriangle className="h-3 w-3" />
              <span>Partial metadata</span>
            </div>
          )}
        </div>

        {/* Right: Actions */}
        <div className="flex shrink-0 items-center gap-2">
          {changeSummaryLabel && (
            <span className="hidden rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-neutral-300 tabular-nums lg:inline-flex">
              {changeSummaryLabel}
            </span>
          )}

          {/* Pull with inline confirmation when dirty */}
          <div ref={pullConfirmRef} className="relative">
            <button
              type="button"
              disabled={pulling}
              onClick={() => {
                if (diff.hasChanges) {
                  setConfirmPullOpen((v) => !v);
                } else {
                  onPull();
                }
              }}
              title="Refresh layout from iPhone"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-xs font-medium text-neutral-200 transition hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={["h-3.5 w-3.5", pulling ? "animate-spin" : ""].join(" ")} />
              Pull
            </button>

            {confirmPullOpen && (
              <div
                role="dialog"
                aria-label="Confirm pull from iPhone"
                className="absolute right-0 top-full mt-2 w-64 rounded-2xl border border-amber-400/30 bg-neutral-950/95 p-3.5 shadow-2xl backdrop-blur-2xl"
              >
                <p className="text-xs leading-relaxed text-neutral-200">
                  Discard your unsaved draft changes and re-pull the live layout from your iPhone?
                </p>
                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmPullOpen(false)}
                    className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] font-medium text-neutral-300 transition hover:bg-white/10"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmPullOpen(false);
                      onPull();
                    }}
                    className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition hover:bg-amber-500/30"
                  >
                    Discard & Pull
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center overflow-hidden rounded-lg border border-white/10 bg-white/[0.04]">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title="Undo (⌘Z)"
              aria-label="Undo"
              className="inline-flex h-8 w-8 items-center justify-center text-neutral-200 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <div className="h-4 w-px bg-white/10" />
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title="Redo (⇧⌘Z)"
              aria-label="Redo"
              className="inline-flex h-8 w-8 items-center justify-center text-neutral-200 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <span title={applyDisabledReason ?? "Review and apply changes to your iPhone"}>
            <button
              type="button"
              onClick={onOpenApply}
              disabled={applyDisabled}
              className={[
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
                applyDisabled
                  ? "cursor-not-allowed border border-white/10 bg-white/[0.04] text-neutral-500"
                  : "border border-sky-400/50 bg-sky-500 text-white shadow-[0_0_20px_rgba(14,165,233,0.35)] hover:bg-sky-400",
              ].join(" ")}
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Apply</span>
              {diff.hasChanges && (
                <span
                  className={[
                    "inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums",
                    applyDisabled
                      ? "bg-white/10 text-neutral-400"
                      : "bg-white/25 text-white",
                  ].join(" ")}
                >
                  {diff.appsMoved > 0 ? diff.appsMoved : "•"}
                </span>
              )}
            </button>
          </span>
        </div>
      </div>

      {/* Backup Preview Banner */}
      {previewingBackupLabel !== null && (
        <div className="flex items-center justify-between gap-3 border-t border-amber-400/25 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-100">
          <div className="flex min-w-0 items-center gap-2">
            <ArchiveRestore className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span className="truncate">
              Previewing backup:{" "}
              <strong className="font-semibold text-white">{previewingBackupLabel}</strong>
              <span className="ml-2 hidden text-[11px] text-amber-200/80 sm:inline">
                (missing apps are flagged in red; nothing has been written to your iPhone)
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={onExitBackupPreview}
            className="shrink-0 rounded-md border border-amber-300/35 bg-amber-400/20 px-2.5 py-1 text-[11px] font-semibold text-amber-50 transition hover:bg-amber-400/30"
          >
            Back to Live
          </button>
        </div>
      )}
    </header>
  );
}
