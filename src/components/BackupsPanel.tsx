import {
  Archive,
  Eye,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";
import type { BackupMeta, BackupReason } from "../state/types";

export interface BackupsPanelProps {
  backups: BackupMeta[];
  loading: boolean;
  previewingBackupId: string | null;
  onCreateBackup: (label: string | null) => Promise<void>;
  onPreviewBackup: (backup: BackupMeta) => Promise<void>;
  onRestoreBackup: (backup: BackupMeta) => void;
  onRefresh: () => void;
}

const REASON_STYLES: Record<BackupReason, { label: string; className: string }> = {
  initial: {
    label: "Initial",
    className: "border-emerald-400/30 bg-emerald-500/15 text-emerald-200",
  },
  "pre-apply": {
    label: "Pre-apply",
    className: "border-sky-400/30 bg-sky-500/15 text-sky-200",
  },
  manual: {
    label: "Manual",
    className: "border-purple-400/30 bg-purple-500/15 text-purple-200",
  },
};

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function BackupsPanel({
  backups,
  loading,
  previewingBackupId,
  onCreateBackup,
  onPreviewBackup,
  onRestoreBackup,
  onRefresh,
}: BackupsPanelProps) {
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [previewingId, setPreviewingId] = useState<string | null>(null);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onCreateBackup(label.trim() || null);
      setLabel("");
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = async (backup: BackupMeta) => {
    if (previewingId) return;
    setPreviewingId(backup.id);
    try {
      await onPreviewBackup(backup);
    } finally {
      setPreviewingId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Manual Snapshot Form */}
      <form
        onSubmit={handleSave}
        className="shrink-0 border-b border-white/[0.07] p-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="backup-label-input"
            className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400"
          >
            Snapshots
          </label>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh backups"
            aria-label="Refresh backups"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={["h-3.5 w-3.5", loading ? "animate-spin" : ""].join(" ")} />
          </button>
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          <input
            id="backup-label-input"
            type="text"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Optional label (e.g. Before rainbow)"
            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-neutral-100 placeholder-neutral-500 outline-none transition focus:border-sky-400/60"
          />
          <button
            type="submit"
            disabled={saving}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-100 transition hover:bg-sky-500/30 disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Save
          </button>
        </div>
        <p className="mt-1.5 text-[11px] text-neutral-500">
          Captures the live layout currently on your iPhone.
        </p>
      </form>

      {/* Backups List */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
        {loading && backups.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-neutral-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            <p className="mt-2 text-xs">Loading snapshots…</p>
          </div>
        ) : backups.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-10 text-center">
            <Archive className="h-6 w-6 text-neutral-600" />
            <p className="mt-2 text-xs font-medium text-neutral-300">No backups yet</p>
            <p className="mt-1 text-[11px] text-neutral-500">
              Pulling or applying automatically creates safety snapshots.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {backups.map((backup) => {
              const reasonStyle = REASON_STYLES[backup.reason] ?? REASON_STYLES.manual;
              const isPreviewing = previewingBackupId === backup.id;
              const isLoadingPreview = previewingId === backup.id;
              return (
                <li
                  key={backup.id}
                  className={[
                    "rounded-2xl border p-3 transition",
                    isPreviewing
                      ? "border-amber-400/40 bg-amber-500/[0.07]"
                      : "border-white/[0.08] bg-white/[0.03] hover:border-white/15",
                  ].join(" ")}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={[
                            "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                            reasonStyle.className,
                          ].join(" ")}
                        >
                          {reasonStyle.label}
                        </span>
                        {isPreviewing && (
                          <span className="inline-flex items-center rounded-md border border-amber-400/35 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                            Previewing
                          </span>
                        )}
                      </div>
                      {backup.label && (
                        <p className="mt-1.5 truncate text-xs font-medium text-white">
                          {backup.label}
                        </p>
                      )}
                      <p className="mt-1 text-[11px] text-neutral-400 tabular-nums">
                        {formatTimestamp(backup.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-2 text-[11px] text-neutral-400 tabular-nums">
                    <span>{backup.pageCount}p</span>
                    <span className="text-neutral-600">·</span>
                    <span>{backup.folderCount}f</span>
                    <span className="text-neutral-600">·</span>
                    <span>{backup.appCount} apps</span>
                  </div>

                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isLoadingPreview}
                      onClick={() => void handlePreview(backup)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-neutral-200 transition hover:bg-white/[0.1] hover:text-white disabled:opacity-60"
                    >
                      {isLoadingPreview ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                      Preview in Editor
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestoreBackup(backup)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Restore
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
