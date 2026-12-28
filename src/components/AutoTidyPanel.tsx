import {
  AlertCircle,
  ArrowDownAZ,
  FolderKanban,
  LayoutGrid,
  Loader2,
  Lock,
  Minus,
  Palette,
  Plus,
  Rainbow,
  Shield,
  Smartphone,
  Sparkles,
  Wand2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BridgeClient } from "../lib/bridgeClient";
import type {
  AlphabeticalStyle,
  AppMetadata,
  AppleThirdPartyMode,
  LayoutModel,
  LooseOnlyGroupBy,
  SingletonBehavior,
  SortInsideFolder,
  TidyMode,
  TidyOptions,
} from "../state/types";

export interface AutoTidyPanelProps {
  layout: LayoutModel;
  metadata: Record<string, AppMetadata>;
  udid: string;
  client: BridgeClient;
  enriching: boolean;
  onPreviewApplied: (layout: LayoutModel, modeLabel: string) => void;
  onToggleDockLock: () => void;
  onTogglePageLock: (pageIndex: number) => void;
  onSetWidgetPagesLocked: (locked: boolean) => void;
  onError: (message: string) => void;
}

interface ModeDefinition {
  id: TidyMode;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const MODES: ModeDefinition[] = [
  {
    id: "category",
    label: "Category",
    description: "Group apps by App Store & Apple genre",
    icon: FolderKanban,
  },
  {
    id: "color_folders",
    label: "Color (Folders)",
    description: "One folder per dominant icon hue",
    icon: Palette,
  },
  {
    id: "color_rainbow",
    label: "Color (Rainbow)",
    description: "Flow apps smoothly across pages",
    icon: Rainbow,
  },
  {
    id: "alphabetical",
    label: "Alphabetical",
    description: "Sort A–Z flat or into letter folders",
    icon: ArrowDownAZ,
  },
  {
    id: "apple_vs_third_party",
    label: "Apple vs. Third-Party",
    description: "Separate stock Apple apps from downloads",
    icon: Smartphone,
  },
  {
    id: "loose_only",
    label: "Loose Apps Only",
    description: "Organize loose apps; keep folders intact",
    icon: LayoutGrid,
  },
];

const DEFAULT_OPTIONS: TidyOptions = {
  mode: "category",
  minFolderSize: 2,
  singletonBehavior: "loose",
  sortInsideFolder: "az",
  mergeDuplicateFolders: true,
  keepMulticolorBucket: true,
  alphabeticalStyle: "flat",
  appleThirdPartyMode: "category",
  looseOnlyGroupBy: "category",
  excludeAppleApps: true,
};

function SegmentedToggle<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div>
      <div className="mb-1.5 text-[11px] font-medium text-neutral-400">{label}</div>
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.08] bg-black/40 p-1">
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(opt.value)}
              className={[
                "rounded-lg px-2 py-1.5 text-[11px] font-medium transition",
                active
                  ? "bg-white/12 text-white shadow-sm"
                  : "text-neutral-400 hover:text-neutral-200",
              ].join(" ")}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AutoTidyPanel({
  layout,
  metadata,
  udid,
  client,
  enriching,
  onPreviewApplied,
  onToggleDockLock,
  onTogglePageLock,
  onSetWidgetPagesLocked,
  onError,
}: AutoTidyPanelProps) {
  const [options, setOptions] = useState<TidyOptions>(DEFAULT_OPTIONS);
  const [running, setRunning] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const latestContextRef = useRef({ udid, layout });
  latestContextRef.current = { udid, layout };

  useEffect(() => {
    reqSeqRef.current += 1;
    setRunning(false);
    setLocalError(null);
  }, [udid, layout]);

  const pageOne = useMemo(
    () => layout.pages.find((p) => p.index === 1) ?? null,
    [layout.pages],
  );
  const widgetPages = useMemo(
    () => layout.pages.filter((p) => p.reservedWidgetSlots > 0),
    [layout.pages],
  );
  const unlockedAppleCount = useMemo(() => {
    let count = 0;
    const isApple = (app: { id: string; bundleId: string | null }) =>
      metadata[app.id]?.isApple ?? Boolean(app.bundleId?.startsWith("com.apple."));
    for (const page of layout.pages) {
      if (page.locked) continue;
      for (const item of page.items) {
        if (item.type === "app") {
          if (isApple(item)) count += 1;
        } else {
          for (const app of item.apps) {
            if (isApple(app)) count += 1;
          }
        }
      }
    }
    return count;
  }, [layout.pages, metadata]);
  const excludeAppleDisabled = options.mode === "apple_vs_third_party";
  const allWidgetPagesLocked =
    widgetPages.length > 0 && widgetPages.every((p) => p.locked);
  const someWidgetPagesLocked =
    widgetPages.some((p) => p.locked) && !allWidgetPagesLocked;

  const showKeepMulticolor =
    options.mode === "color_folders" ||
    (options.mode === "loose_only" && options.looseOnlyGroupBy === "color");
  const showCategoryGrouping =
    options.mode === "category" ||
    (options.mode === "apple_vs_third_party" && options.appleThirdPartyMode === "category") ||
    (options.mode === "loose_only" && options.looseOnlyGroupBy === "category");
  const showSortInsideFolder =
    options.mode === "category" ||
    options.mode === "color_folders" ||
    options.mode === "apple_vs_third_party" ||
    options.mode === "loose_only";
  const showMergeDuplicateFolders = options.mode === "loose_only";

  const activeModeDef = MODES.find((m) => m.id === options.mode) ?? MODES[0];

  const handlePreview = async () => {
    if (running) return;
    const reqSeq = reqSeqRef.current + 1;
    reqSeqRef.current = reqSeq;
    const reqUdid = udid;
    const reqLayout = layout;
    setRunning(true);
    setLocalError(null);
    try {
      const effectiveOptions: TidyOptions = {
        ...options,
        excludeAppleApps: excludeAppleDisabled ? false : Boolean(options.excludeAppleApps),
      };
      const nextLayout = await client.previewTidy(reqUdid, reqLayout, metadata, effectiveOptions);
      if (
        reqSeq !== reqSeqRef.current ||
        latestContextRef.current.udid !== reqUdid ||
        latestContextRef.current.layout !== reqLayout
      ) {
        return;
      }
      onPreviewApplied(nextLayout, activeModeDef.label);
    } catch (err) {
      if (
        reqSeq !== reqSeqRef.current ||
        latestContextRef.current.udid !== reqUdid ||
        latestContextRef.current.layout !== reqLayout
      ) {
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to preview Auto-Tidy.";
      setLocalError(message);
      onError(message);
    } finally {
      if (reqSeq === reqSeqRef.current) {
        setRunning(false);
      }
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3.5">
        {/* Modes */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
              Mode
            </h2>
            {enriching && (
              <span className="inline-flex items-center gap-1 text-[10px] text-sky-300">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                Enriching…
              </span>
            )}
          </div>
          <div className="space-y-1.5">
            {MODES.map((mode) => {
              const Icon = mode.icon;
              const selected = options.mode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setOptions((prev) => ({ ...prev, mode: mode.id }))}
                  className={[
                    "flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition",
                    selected
                      ? "border-sky-400/45 bg-sky-500/15 text-white shadow-[inset_0_0_0_1px_rgba(56,189,248,0.12)]"
                      : "border-white/[0.06] bg-white/[0.025] text-neutral-300 hover:border-white/15 hover:bg-white/[0.05]",
                  ].join(" ")}
                >
                  <span
                    className={[
                      "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                      selected
                        ? "border-sky-400/40 bg-sky-500/20 text-sky-200"
                        : "border-white/10 bg-black/30 text-neutral-400",
                    ].join(" ")}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">{mode.label}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-neutral-400">
                      {mode.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Mode-specific & Folder Options */}
        <section className="space-y-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            <Sparkles className="h-3 w-3 text-sky-300" />
            Options
          </div>

          {showKeepMulticolor && (
            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-neutral-200">
              <span>Keep Multicolor folder</span>
              <input
                type="checkbox"
                checked={options.keepMulticolorBucket}
                onChange={(event) =>
                  setOptions((prev) => ({
                    ...prev,
                    keepMulticolorBucket: event.target.checked,
                  }))
                }
                className="h-4 w-4 rounded border-white/20 bg-black/50 accent-sky-500"
              />
            </label>
          )}

          {options.mode === "color_rainbow" && (
            <p className="text-[11px] leading-relaxed text-neutral-400">
              Places apps directly on unlocked Home Screen pages sorted from light to red–violet to
              dark. No folders are created.
            </p>
          )}

          {options.mode === "alphabetical" && (
            <SegmentedToggle<AlphabeticalStyle>
              label="Layout style"
              value={options.alphabeticalStyle}
              options={[
                { value: "flat", label: "Flat A–Z" },
                { value: "letter_folders", label: "Letter folders" },
              ]}
              onChange={(alphabeticalStyle) =>
                setOptions((prev) => ({ ...prev, alphabeticalStyle }))
              }
            />
          )}

          {options.mode === "apple_vs_third_party" && (
            <SegmentedToggle<AppleThirdPartyMode>
              label="Inside groups"
              value={options.appleThirdPartyMode}
              options={[
                { value: "category", label: "By Category" },
                { value: "az", label: "A–Z" },
              ]}
              onChange={(appleThirdPartyMode) =>
                setOptions((prev) => ({ ...prev, appleThirdPartyMode }))
              }
            />
          )}

          {options.mode === "loose_only" && (
            <SegmentedToggle<LooseOnlyGroupBy>
              label="Group loose apps by"
              value={options.looseOnlyGroupBy}
              options={[
                { value: "category", label: "Category" },
                { value: "color", label: "Color" },
              ]}
              onChange={(looseOnlyGroupBy) =>
                setOptions((prev) => ({ ...prev, looseOnlyGroupBy }))
              }
            />
          )}

          {showCategoryGrouping && (
            <SegmentedToggle<SingletonBehavior>
              label="Single apps"
              value={options.singletonBehavior}
              options={[
                { value: "loose", label: "Keep loose" },
                { value: "other_folder", label: "Other folder" },
              ]}
              onChange={(singletonBehavior) =>
                setOptions((prev) => ({ ...prev, singletonBehavior }))
              }
            />
          )}

          {showSortInsideFolder && (
            <SegmentedToggle<SortInsideFolder>
              label="Sort inside folders"
              value={options.sortInsideFolder}
              options={[
                { value: "az", label: "A–Z" },
                { value: "color", label: "By color" },
              ]}
              onChange={(sortInsideFolder) =>
                setOptions((prev) => ({ ...prev, sortInsideFolder }))
              }
            />
          )}

          {showMergeDuplicateFolders && (
            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-neutral-200">
              <span>Merge duplicate folders</span>
              <input
                type="checkbox"
                checked={options.mergeDuplicateFolders}
                onChange={(event) =>
                  setOptions((prev) => ({
                    ...prev,
                    mergeDuplicateFolders: event.target.checked,
                  }))
                }
                className="h-4 w-4 rounded border-white/20 bg-black/50 accent-sky-500"
              />
            </label>
          )}

          {showCategoryGrouping && (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="text-xs text-neutral-200">Min folder size</span>
              <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-black/40 p-0.5">
                <button
                  type="button"
                  aria-label="Decrease min folder size"
                  disabled={options.minFolderSize <= 2}
                  onClick={() =>
                    setOptions((prev) => ({
                      ...prev,
                      minFolderSize: Math.max(2, prev.minFolderSize - 1),
                    }))
                  }
                  className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-300 transition hover:bg-white/10 disabled:opacity-35"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span className="w-6 text-center text-xs font-semibold text-white tabular-nums">
                  {options.minFolderSize}
                </span>
                <button
                  type="button"
                  aria-label="Increase min folder size"
                  disabled={options.minFolderSize >= 12}
                  onClick={() =>
                    setOptions((prev) => ({
                      ...prev,
                      minFolderSize: Math.min(12, prev.minFolderSize + 1),
                    }))
                  }
                  className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-300 transition hover:bg-white/10 disabled:opacity-35"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Guardrails */}
        <section className="space-y-2.5 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            <Shield className="h-3 w-3 text-emerald-300" />
            Guardrails
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-neutral-200">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-neutral-500" />
              Lock Dock
            </span>
            <input
              type="checkbox"
              checked={layout.dockLocked}
              onChange={onToggleDockLock}
              className="h-4 w-4 rounded border-white/20 bg-black/50 accent-emerald-500"
            />
          </label>

          <label
            className={[
              "flex items-center justify-between gap-2 text-xs",
              pageOne ? "cursor-pointer text-neutral-200" : "cursor-not-allowed text-neutral-500",
            ].join(" ")}
          >
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-neutral-500" />
              Lock Page 1
            </span>
            <input
              type="checkbox"
              checked={pageOne?.locked ?? false}
              disabled={!pageOne}
              onChange={() => onTogglePageLock(1)}
              className="h-4 w-4 rounded border-white/20 bg-black/50 accent-emerald-500"
            />
          </label>

          <label
            className={[
              "flex items-center justify-between gap-2 text-xs",
              widgetPages.length > 0
                ? "cursor-pointer text-neutral-200"
                : "cursor-not-allowed text-neutral-500",
            ].join(" ")}
          >
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-neutral-500" />
              <span>Lock Widget Pages</span>
              {widgetPages.length > 0 && (
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-300 tabular-nums">
                  {widgetPages.length}
                </span>
              )}
            </span>
            <input
              type="checkbox"
              checked={allWidgetPagesLocked}
              ref={(el) => {
                if (el) el.indeterminate = someWidgetPagesLocked;
              }}
              disabled={widgetPages.length === 0}
              onChange={(event) => onSetWidgetPagesLocked(event.target.checked)}
              className="h-4 w-4 rounded border-white/20 bg-black/50 accent-emerald-500"
            />
          </label>

          <label
            title={
              excludeAppleDisabled
                ? "Apple vs. Third-Party mode groups Apple default apps separately"
                : "Keep Apple stock apps and Apple-only folders untouched in place"
            }
            className={[
              "flex items-center justify-between gap-2 text-xs",
              excludeAppleDisabled
                ? "cursor-not-allowed text-neutral-500"
                : "cursor-pointer text-neutral-200",
            ].join(" ")}
          >
            <span className="inline-flex items-center gap-1.5">
              <Smartphone className="h-3 w-3 text-neutral-500" />
              <span>Skip Apple default apps</span>
              {unlockedAppleCount > 0 && (
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-300 tabular-nums">
                  {unlockedAppleCount}
                </span>
              )}
            </span>
            <input
              type="checkbox"
              checked={!excludeAppleDisabled && Boolean(options.excludeAppleApps)}
              disabled={excludeAppleDisabled}
              onChange={(event) =>
                setOptions((prev) => ({
                  ...prev,
                  excludeAppleApps: event.target.checked,
                }))
              }
              className="h-4 w-4 rounded border-white/20 bg-black/50 accent-emerald-500"
            />
          </label>
        </section>

        {localError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] leading-relaxed text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
            <span>{localError}</span>
          </div>
        )}
      </div>

      {/* Sticky Footer Action */}
      <div className="shrink-0 border-t border-white/[0.07] bg-neutral-950/60 p-3.5 backdrop-blur-xl">
        <button
          type="button"
          onClick={() => void handlePreview()}
          disabled={running}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-sky-400/50 bg-sky-500 px-3.5 py-2.5 text-xs font-semibold text-white shadow-[0_0_24px_rgba(14,165,233,0.3)] transition hover:bg-sky-400 disabled:opacity-60"
        >
          {running ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Wand2 className="h-4 w-4" />
          )}
          {running ? "Generating Preview…" : "Preview Auto-Tidy"}
        </button>
        <p className="mt-2 text-center text-[10px] text-neutral-500">
          Non-destructive preview · press ⌘Z anytime to undo
        </p>
      </div>
    </div>
  );
}
