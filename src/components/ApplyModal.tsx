import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { BridgeError, type BridgeClient } from "../lib/bridgeClient";
import { computeLayoutDiff } from "../state/diff";
import type {
  ApplyResponse,
  BackupMeta,
  ConnectionType,
  LayoutModel,
  PageItem,
  PreviewApplyResponse,
} from "../state/types";

export interface ApplyModalProps {
  mode: "apply" | "restore";
  udid: string;
  client: BridgeClient;
  draftLayout: LayoutModel;
  backup?: BackupMeta | null;
  connectionType?: ConnectionType | null;
  onClose: () => void;
  onSuccessReload: (readbackLayout: LayoutModel) => void;
  onMismatch?: (result: ApplyResponse) => void;
}

type ModalPhase =
  | "loading_preview"
  | "preview_error"
  | "ready"
  | "writing"
  | "success"
  | "mismatch"
  | "write_error"
  | "rolling_back";

const PROGRESS_STEPS = [
  "Backing up current layout…",
  "Pushing to iPhone…",
  "Verifying readback…",
];

function collectAppNames(layout: LayoutModel): Map<string, string> {
  const map = new Map<string, string>();
  const scan = (items: PageItem[]) => {
    for (const item of items) {
      if (item.type === "app") {
        map.set(item.id, item.displayName);
      } else {
        for (const app of item.apps) {
          map.set(app.id, app.displayName);
        }
      }
    }
  };
  scan(layout.dock);
  for (const page of layout.pages) scan(page.items);
  return map;
}

export function ApplyModal({
  mode,
  udid,
  client,
  draftLayout,
  backup,
  connectionType,
  onClose,
  onSuccessReload,
  onMismatch,
}: ApplyModalProps) {
  const [phase, setPhase] = useState<ModalPhase>("loading_preview");
  const [preview, setPreview] = useState<PreviewApplyResponse | null>(null);
  const [result, setResult] = useState<ApplyResponse | null>(null);
  const [rollbackTargetBackupId, setRollbackTargetBackupId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string[]>([]);
  const [rollbackError, setRollbackError] = useState<string | null>(null);
  const [progressStep, setProgressStep] = useState(0);
  const [wasRollback, setWasRollback] = useState(false);
  const [previewAttempt, setPreviewAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setPhase("loading_preview");
    setErrorMsg(null);
    setErrorDetails([]);
    setRollbackError(null);
    setPreview(null);
    setResult(null);
    setRollbackTargetBackupId(null);
    setWasRollback(false);

    const runPreview = async () => {
      try {
        const res =
          mode === "restore" && backup
            ? await client.previewRestore(udid, backup.id, connectionType)
            : await client.previewApply(udid, draftLayout, connectionType);
        if (cancelled) return;
        setPreview(res);
        setPhase("ready");
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to prepare preview.");
        if (err instanceof BridgeError && err.validation?.errors?.length) {
          setErrorDetails(err.validation.errors);
        }
        setPhase("preview_error");
      }
    };

    void runPreview();
    return () => {
      cancelled = true;
    };
  }, [mode, udid, client, draftLayout, backup, connectionType, previewAttempt]);

  useEffect(() => {
    if (phase !== "writing") {
      setProgressStep(0);
      return;
    }
    const timer1 = window.setTimeout(() => setProgressStep(1), 650);
    const timer2 = window.setTimeout(() => setProgressStep(2), 1800);
    return () => {
      window.clearTimeout(timer1);
      window.clearTimeout(timer2);
    };
  }, [phase]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        phase !== "writing" &&
        phase !== "rolling_back"
      ) {
        event.stopPropagation();
        if (phase === "success" && result) {
          onSuccessReload(result.readbackLayout);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, result, onClose, onSuccessReload]);

  const diff = useMemo(() => {
    if (!preview) return null;
    return computeLayoutDiff(preview.liveLayout, preview.reconciledLayout);
  }, [preview]);

  const appNames = useMemo(() => {
    const map = collectAppNames(draftLayout);
    if (preview) {
      for (const [id, name] of collectAppNames(preview.liveLayout)) {
        map.set(id, name);
      }
      for (const [id, name] of collectAppNames(preview.reconciledLayout)) {
        map.set(id, name);
      }
    }
    return map;
  }, [draftLayout, preview]);

  const widgetSummary = useMemo(() => {
    const source = preview?.reconciledLayout ?? draftLayout;
    return source.pages
      .filter((p) => p.reservedWidgetSlots > 0)
      .map((p) => `Page ${p.index}: ${p.reservedWidgetSlots} widget slots`);
  }, [preview, draftLayout]);

  const lockedSummary = useMemo(() => {
    if (mode !== "apply") return [];
    const labels: string[] = [];
    if (draftLayout.dockLocked) labels.push("Dock");
    for (const p of draftLayout.pages) {
      if (p.locked) labels.push(`Page ${p.index}`);
    }
    return labels;
  }, [mode, draftLayout]);

  const hasDelta =
    preview !== null &&
    (preview.delta.addedIds.length > 0 || preview.delta.droppedIds.length > 0);

  const handleConfirm = async () => {
    if (!preview || !preview.validation.ok) return;
    setPhase("writing");
    setRollbackTargetBackupId(null);
    setErrorMsg(null);
    setErrorDetails([]);
    setRollbackError(null);
    try {
      const res =
        mode === "restore" && backup
          ? await client.restoreBackup(udid, backup.id, connectionType)
          : await client.applyLayout(udid, preview.reconciledLayout, connectionType);
      setResult(res);
      if (res.verified) {
        setPhase("success");
      } else {
        setRollbackTargetBackupId(res.backupId);
        onMismatch?.(res);
        setPhase("mismatch");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to write layout to iPhone.");
      if (err instanceof BridgeError && err.validation?.errors?.length) {
        setErrorDetails(err.validation.errors);
      }
      setPhase("write_error");
    }
  };

  const handleRollback = async () => {
    const targetBackupId = rollbackTargetBackupId ?? result?.backupId;
    if (!targetBackupId) return;
    setPhase("rolling_back");
    setRollbackError(null);
    try {
      const rollbackRes = await client.restoreBackup(udid, targetBackupId, connectionType);
      setResult(rollbackRes);
      if (rollbackRes.verified) {
        setWasRollback(true);
        setPhase("success");
      } else {
        onMismatch?.(rollbackRes);
        setPhase("mismatch");
      }
    } catch (err) {
      setRollbackError(
        err instanceof Error ? err.message : "Rollback failed. You can retry below.",
      );
      setPhase("mismatch");
    }
  };

  const isBusy = phase === "writing" || phase === "rolling_back";

  const formatAppId = (id: string) => {
    const name = appNames.get(id);
    return name && name !== id ? name : id;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="apply-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
      onClick={() => {
        if (isBusy) return;
        if (phase === "success" && result) {
          onSuccessReload(result.readbackLayout);
        } else {
          onClose();
        }
      }}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-white/12 bg-[#121318]/95 text-neutral-100 shadow-2xl backdrop-blur-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div className="min-w-0">
            <h2 id="apply-modal-title" className="text-base font-semibold tracking-tight text-white">
              {mode === "restore" ? "Restore Backup to iPhone" : "Apply Layout to iPhone"}
            </h2>
            {mode === "restore" && backup && (
              <p className="mt-0.5 truncate text-xs text-neutral-400">
                {backup.label ?? backup.createdAt}
              </p>
            )}
          </div>
          {!isBusy && (
            <button
              type="button"
              aria-label="Close modal"
              onClick={() => {
                if (phase === "success" && result) {
                  onSuccessReload(result.readbackLayout);
                } else {
                  onClose();
                }
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-neutral-400 transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {phase === "loading_preview" && (
            <div className="flex flex-col items-center justify-center py-10 text-neutral-300">
              <Loader2 className="h-7 w-7 animate-spin text-sky-400" />
              <p className="mt-3 text-sm font-medium">Checking live iPhone state…</p>
              <p className="mt-1 text-xs text-neutral-500">
                Reconciling installed apps and running pre-write safety checks.
              </p>
            </div>
          )}

          {phase === "preview_error" && (
            <div className="space-y-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-100">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                <div>
                  <p className="font-semibold text-rose-200">Could not prepare preview</p>
                  <p className="mt-1 leading-relaxed text-rose-100/90">{errorMsg}</p>
                </div>
              </div>
              {errorDetails.length > 0 && (
                <ul className="list-disc space-y-1 pl-6 text-rose-200/90">
                  {errorDetails.map((detail, idx) => (
                    <li key={idx}>{detail}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {phase === "ready" && preview && diff && (
            <>
              {/* Diff Summary */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-500">
                    Pages
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-white tabular-nums">
                    <span>{diff.pagesBefore}</span>
                    <ArrowRight className="h-3.5 w-3.5 text-neutral-500" />
                    <span>{diff.pagesAfter}</span>
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-500">
                    Folders
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-white tabular-nums">
                    <span>{diff.foldersBefore}</span>
                    <ArrowRight className="h-3.5 w-3.5 text-neutral-500" />
                    <span>{diff.foldersAfter}</span>
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-500">
                    Changes
                  </div>
                  <div className="mt-1 text-sm font-semibold text-sky-300 tabular-nums">
                    {diff.appsMoved > 0
                      ? `${diff.appsMoved} moved`
                      : diff.hasChanges
                        ? "Order/names"
                        : "None"}
                  </div>
                </div>
              </div>

              {(widgetSummary.length > 0 || lockedSummary.length > 0) && (
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {widgetSummary.map((label) => (
                    <span
                      key={label}
                      className="rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-200"
                    >
                      {label} preserved
                    </span>
                  ))}
                  {lockedSummary.length > 0 && (
                    <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 text-neutral-300">
                      Locked: {lockedSummary.join(", ")}
                    </span>
                  )}
                </div>
              )}

              {/* Live Changes Reconciled */}
              {hasDelta && (
                <div
                  data-testid="live-changes-reconciled"
                  className="space-y-2 rounded-2xl border border-sky-400/30 bg-sky-500/10 p-3.5 text-xs"
                >
                  <div className="flex items-center gap-2 font-semibold text-sky-100">
                    <Sparkles className="h-4 w-4 text-sky-300" />
                    <span>Live Changes Reconciled</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-sky-100/80">
                    Apps changed on your iPhone since this layout was prepared. We reconciled them
                    automatically so nothing is lost:
                  </p>
                  {preview.delta.addedIds.length > 0 && (
                    <div className="text-[11px] text-emerald-200">
                      <span className="font-semibold">
                        Added ({preview.delta.addedIds.length}):{" "}
                      </span>
                      <span>{preview.delta.addedIds.map(formatAppId).join(", ")}</span>
                    </div>
                  )}
                  {preview.delta.droppedIds.length > 0 && (
                    <div className="text-[11px] text-amber-200">
                      <span className="font-semibold">
                        Removed ({preview.delta.droppedIds.length}):{" "}
                      </span>
                      <span>{preview.delta.droppedIds.map(formatAppId).join(", ")}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Confirmable Warning Banner (e.g. App Library-only apps) */}
              {preview.validation.warnings.length > 0 && (
                <div
                  role="alert"
                  data-testid="validation-warnings-banner"
                  className="space-y-1.5 rounded-2xl border border-amber-400/35 bg-amber-500/10 p-3.5 text-xs text-amber-100"
                >
                  <div className="flex items-center gap-2 font-semibold text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
                    <span>Please review before confirming</span>
                  </div>
                  <ul className="list-disc space-y-1 pl-5 text-[11px] leading-relaxed text-amber-100/90">
                    {preview.validation.warnings.map((warning, idx) => (
                      <li key={idx}>{warning}</li>
                    ))}
                  </ul>
                  <p className="pt-0.5 text-[10px] text-amber-200/75">
                    You can still confirm below — an automatic pre-apply backup is saved first.
                  </p>
                </div>
              )}

              {/* Hard Pre-write Gate Checklist */}
              {preview.validation.ok ? (
                <div className="flex items-center gap-2.5 rounded-2xl border border-emerald-400/25 bg-emerald-500/[0.08] px-3.5 py-2.5 text-xs text-emerald-100">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300" />
                  <span>
                    All pre-write safety checks passed. A backup snapshot will be created before
                    writing.
                  </span>
                </div>
              ) : (
                <div
                  role="alert"
                  className="space-y-1.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-100"
                >
                  <div className="flex items-center gap-2 font-semibold text-rose-200">
                    <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
                    <span>Blocked by pre-write safety checks</span>
                  </div>
                  <ul className="list-disc space-y-1 pl-5 text-[11px] leading-relaxed text-rose-100/90">
                    {preview.validation.errors.map((err, idx) => (
                      <li key={idx}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          {phase === "writing" && (
            <div className="space-y-4 py-6">
              <div className="flex flex-col items-center text-center">
                <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
                <p className="mt-3 text-sm font-semibold text-white">
                  {PROGRESS_STEPS[progressStep]}
                </p>
                <p className="mt-1 text-xs text-neutral-400">
                  Keep your iPhone connected and unlocked until verification finishes.
                </p>
              </div>
              <ol className="mx-auto max-w-xs space-y-2 text-xs">
                {PROGRESS_STEPS.map((label, idx) => {
                  const done = idx < progressStep;
                  const active = idx === progressStep;
                  return (
                    <li
                      key={label}
                      className={[
                        "flex items-center gap-2.5 rounded-xl border px-3 py-2",
                        done
                          ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-200"
                          : active
                            ? "border-sky-400/35 bg-sky-500/15 text-sky-100"
                            : "border-white/[0.06] bg-white/[0.02] text-neutral-500",
                      ].join(" ")}
                    >
                      {done ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                      ) : active ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-300" />
                      ) : (
                        <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-neutral-600" />
                      )}
                      <span>{label}</span>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {phase === "rolling_back" && (
            <div className="flex flex-col items-center justify-center py-10 text-neutral-200">
              <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
              <p className="mt-3 text-sm font-semibold">Rolling back to pre-apply backup…</p>
              <p className="mt-1 text-xs text-neutral-400">Verifying readback after restore.</p>
            </div>
          )}

          {phase === "success" && result && (
            <div className="space-y-3 py-3 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-400/35 bg-emerald-500/15 text-emerald-300">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <h3 className="text-base font-semibold text-white">
                {wasRollback
                  ? "Rolled Back & Verified"
                  : mode === "restore"
                    ? "Backup Restored & Verified"
                    : "Layout Applied & Verified"}
              </h3>
              <p className="text-xs leading-relaxed text-neutral-300">
                Readback from your iPhone matched the target layout cleanly.
              </p>

              {result.timedOutWrite && (
                <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3 text-left text-xs leading-relaxed text-amber-100">
                  <strong className="font-semibold text-amber-200">Note:</strong> SpringBoard timed
                  out replying to the write request, but the follow-up readback verified cleanly.
                </div>
              )}

              <p className="text-[11px] text-neutral-500 font-mono">
                Saved backup: {result.backupId}
              </p>
            </div>
          )}

          {phase === "mismatch" && result && (
            <div className="space-y-3 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-100">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-rose-100">
                    Readback verification mismatch
                  </p>
                  <p className="mt-1 leading-relaxed text-rose-100/90">
                    {result.mismatchReason ??
                      "The layout read back from your iPhone did not exactly match the expected layout."}
                  </p>
                  <p className="mt-2 font-mono text-[11px] text-rose-200/80">
                    Pre-apply backup: {rollbackTargetBackupId ?? result.backupId}
                  </p>
                </div>
              </div>
              {rollbackError && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-[11px] leading-relaxed text-amber-100"
                >
                  <strong className="font-semibold text-amber-200">Rollback failed:</strong>{" "}
                  {rollbackError}
                </div>
              )}
              <button
                type="button"
                onClick={() => void handleRollback()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-amber-300/50 bg-amber-500 px-3.5 py-2.5 text-xs font-semibold text-neutral-950 transition hover:bg-amber-400"
              >
                <RotateCcw className="h-4 w-4" />
                1-Click Rollback
              </button>
            </div>
          )}

          {phase === "write_error" && (
            <div className="space-y-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-100">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                <div>
                  <p className="font-semibold text-rose-200">Write failed</p>
                  <p className="mt-1 leading-relaxed text-rose-100/90">{errorMsg}</p>
                </div>
              </div>
              {errorDetails.length > 0 && (
                <ul className="list-disc space-y-1 pl-6 text-rose-200/90">
                  {errorDetails.map((detail, idx) => (
                    <li key={idx}>{detail}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-white/[0.08] bg-black/25 px-5 py-3.5">
          {phase === "ready" && preview && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-neutral-300 transition hover:bg-white/10 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!preview.validation.ok}
                onClick={() => void handleConfirm()}
                className={[
                  "inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition",
                  preview.validation.ok
                    ? "border border-sky-400/50 bg-sky-500 text-white shadow-[0_0_20px_rgba(14,165,233,0.3)] hover:bg-sky-400"
                    : "cursor-not-allowed border border-white/10 bg-white/[0.04] text-neutral-500",
                ].join(" ")}
              >
                {mode === "restore" ? "Confirm & Restore" : "Confirm & Apply"}
              </button>
            </>
          )}

          {phase === "preview_error" && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-neutral-300 transition hover:bg-white/10 hover:text-white"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => setPreviewAttempt((n) => n + 1)}
                className="rounded-xl border border-sky-400/40 bg-sky-500/20 px-3.5 py-2 text-xs font-semibold text-sky-100 transition hover:bg-sky-500/30"
              >
                Retry
              </button>
            </>
          )}

          {phase === "success" && result && (
            <button
              type="button"
              onClick={() => onSuccessReload(result.readbackLayout)}
              className="rounded-xl border border-emerald-400/40 bg-emerald-500 px-4 py-2 text-xs font-semibold text-neutral-950 transition hover:bg-emerald-400"
            >
              Done
            </button>
          )}

          {(phase === "mismatch" || phase === "write_error") && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-neutral-300 transition hover:bg-white/10 hover:text-white"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
