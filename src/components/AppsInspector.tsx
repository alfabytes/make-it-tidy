import { RotateCcw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { BridgeClient } from "../lib/bridgeClient";
import { iconVersionForItem } from "./AppTile";
import {
  COLOR_BUCKETS,
  type AppItem,
  type AppMetadata,
  type ColorBucket,
  type ColorInfo,
  type LayoutModel,
  type PageItem,
} from "../state/types";

export interface AppsInspectorProps {
  layout: LayoutModel;
  metadata: Record<string, AppMetadata>;
  udid: string;
  client: BridgeClient;
  iconRevision?: number;
  storefront: string;
  onStorefrontChange: (storefront: string) => void;
  onMetadataUpdate: (
    item: AppItem,
    patch: Partial<Pick<AppMetadata, "category" | "categorySource" | "color" | "colorOverridden">>,
    field: "category" | "color",
  ) => void;
  onReenrichItem: (item: AppItem, scope: "category" | "color") => Promise<void>;
  onError: (message: string) => void;
}

interface LocatedApp {
  item: AppItem;
  locationLabel: string;
}

const STOREFRONTS = [
  { code: "id", label: "Indonesia (id)" },
  { code: "us", label: "United States (us)" },
  { code: "gb", label: "United Kingdom (gb)" },
  { code: "jp", label: "Japan (jp)" },
  { code: "au", label: "Australia (au)" },
  { code: "sg", label: "Singapore (sg)" },
];

const COMMON_CATEGORIES = [
  "Books",
  "Business",
  "Creative",
  "Education",
  "Entertainment",
  "Finance",
  "Food & Drink",
  "Games",
  "Health & Fitness",
  "Lifestyle",
  "Medical",
  "Music",
  "Navigation",
  "News",
  "Other",
  "Photo & Video",
  "Productivity",
  "Reading",
  "Reference",
  "Shopping",
  "Social",
  "Social & Communication",
  "Sports",
  "Travel",
  "Travel & Weather",
  "Utilities",
  "Weather",
];

// Mirrors bridge/make_it_tidy/colors.py _CANONICAL_BUCKET_DEFAULTS for immediate optimistic updates.
const CANONICAL_COLOR_DEFAULTS: Record<ColorBucket, [number | null, number, string]> = {
  Red: [0, 0.5, "#ef4444"],
  Orange: [30, 0.5, "#f97316"],
  Yellow: [52, 0.5, "#eab308"],
  Green: [135, 0.45, "#22c55e"],
  Teal: [180, 0.45, "#14b8a6"],
  Blue: [215, 0.5, "#3b82f6"],
  Purple: [275, 0.5, "#a855f7"],
  Pink: [330, 0.6, "#ec4899"],
  Multicolor: [0, 0.5, "#8b5cf6"],
  "White & Light": [null, 0.9, "#f3f4f6"],
  "Black & Dark": [null, 0.15, "#1f2937"],
};

function computeRainbowSortKey(
  bucket: ColorBucket,
  hue: number | null,
  lightness: number,
): [number, number, number] {
  if (bucket === "White & Light") return [0, -Number(lightness.toFixed(4)), 0];
  if (bucket === "Black & Dark") return [2, -Number(lightness.toFixed(4)), 0];
  const h = hue ?? 0;
  const wrapped = ((h % 360) + 360) % 360;
  const shifted = wrapped >= 350 ? wrapped - 360 : wrapped;
  return [1, Number(shifted.toFixed(2)), -Number(lightness.toFixed(4))];
}

function buildOptimisticColorInfo(current: ColorInfo | undefined, bucket: ColorBucket): ColorInfo {
  const [hue, lightness, hex] = CANONICAL_COLOR_DEFAULTS[bucket];
  const hasRealHex =
    current && current.hexColor && current.hexColor !== "#888888" && /^#[0-9a-fA-F]{6}$/.test(current.hexColor);
  return {
    bucket,
    primaryHueBucket: bucket === "Multicolor" ? "Red" : bucket,
    hexColor: hasRealHex ? current.hexColor : hex,
    hue,
    lightness,
    isMulticolor: bucket === "Multicolor",
    rainbowSortKey: computeRainbowSortKey(bucket, hue, lightness),
  };
}

function collectApps(layout: LayoutModel): LocatedApp[] {
  const apps: LocatedApp[] = [];
  const scan = (items: PageItem[], baseLabel: string) => {
    for (const item of items) {
      if (item.type === "app") {
        apps.push({ item, locationLabel: baseLabel });
      } else {
        for (const app of item.apps) {
          apps.push({
            item: app,
            locationLabel: `${baseLabel} · ${item.displayName}`,
          });
        }
      }
    }
  };
  scan(layout.dock, "Dock");
  for (const page of layout.pages) {
    scan(page.items, `Page ${page.index}`);
  }
  apps.sort(
    (a, b) =>
      a.item.displayName.localeCompare(b.item.displayName, undefined, { sensitivity: "base" }) ||
      a.item.id.localeCompare(b.item.id),
  );
  return apps;
}

function AppRowIcon({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (failed) {
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] border border-white/10 bg-white/[0.06] text-xs font-semibold text-neutral-300">
        {name.slice(0, 1).toUpperCase() || "?"}
      </div>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-9 w-9 shrink-0 rounded-[9px] border border-white/10 bg-black/40 object-cover"
    />
  );
}

const DEFAULT_FALLBACK_METADATA: AppMetadata = {
  category: "Other",
  categorySource: "fallback",
  color: {
    bucket: "White & Light",
    primaryHueBucket: "White & Light",
    hexColor: "#888888",
    hue: null,
    lightness: 0.5333,
    isMulticolor: false,
    rainbowSortKey: [0, -0.5333, 0],
  },
  colorOverridden: false,
  isApple: false,
};

export function AppsInspector({
  layout,
  metadata,
  udid,
  client,
  iconRevision,
  storefront,
  onStorefrontChange,
  onMetadataUpdate,
  onReenrichItem,
  onError,
}: AppsInspectorProps) {
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "untagged" | "overrides">("all");
  const [customCategoryForId, setCustomCategoryForId] = useState<string | null>(null);
  const [customCategoryValue, setCustomCategoryValue] = useState("");
  const [savingKeys, setSavingKeys] = useState<ReadonlySet<string>>(() => new Set());

  const setFieldSaving = (key: string, active: boolean) => {
    setSavingKeys((prev) => {
      const next = new Set(prev);
      if (active) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };

  const allApps = useMemo(() => collectApps(layout), [layout]);

  const categoryChoices = useMemo(() => {
    const set = new Set<string>(COMMON_CATEGORIES);
    for (const meta of Object.values(metadata)) {
      if (meta.category) set.add(meta.category);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [metadata]);

  const counts = useMemo(() => {
    let untagged = 0;
    let overrides = 0;
    for (const { item } of allApps) {
      const meta = metadata[item.id];
      if (!meta || meta.category === "Other" || meta.categorySource === "fallback") {
        untagged += 1;
      }
      if (meta && (meta.categorySource === "override" || meta.colorOverridden)) {
        overrides += 1;
      }
    }
    return { untagged, overrides };
  }, [allApps, metadata]);

  const filteredApps = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allApps.filter(({ item, locationLabel }) => {
      const meta = metadata[item.id];
      if (filterMode === "untagged") {
        const isUntagged = !meta || meta.category === "Other" || meta.categorySource === "fallback";
        if (!isUntagged) return false;
      } else if (filterMode === "overrides") {
        const hasOverride = Boolean(
          meta && (meta.categorySource === "override" || meta.colorOverridden),
        );
        if (!hasOverride) return false;
      }
      if (!query) return true;
      return (
        item.displayName.toLowerCase().includes(query) ||
        (item.bundleId ?? "").toLowerCase().includes(query) ||
        locationLabel.toLowerCase().includes(query) ||
        (meta?.category ?? "other").toLowerCase().includes(query) ||
        (meta?.color.bucket ?? "").toLowerCase().includes(query)
      );
    });
  }, [allApps, metadata, search, filterMode]);

  const handleCategoryChange = async (item: AppItem, nextCategory: string | null) => {
    if (!item.bundleId) return;
    const key = `${item.id}:category`;
    setFieldSaving(key, true);
    try {
      await client.setOverride(item.bundleId, { category: nextCategory });
      if (nextCategory === null) {
        await onReenrichItem(item, "category");
      } else {
        onMetadataUpdate(
          item,
          { category: nextCategory, categorySource: "override" },
          "category",
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save category override.";
      onError(msg);
    } finally {
      setFieldSaving(key, false);
    }
  };

  const handleColorChange = async (item: AppItem, nextBucket: ColorBucket | null) => {
    if (!item.bundleId) return;
    const prevMeta = metadata[item.id] ?? {
      ...DEFAULT_FALLBACK_METADATA,
      isApple: item.bundleId.startsWith("com.apple."),
    };
    const key = `${item.id}:color`;
    setFieldSaving(key, true);
    try {
      await client.setOverride(item.bundleId, { colorBucket: nextBucket });
      if (nextBucket === null) {
        await onReenrichItem(item, "color");
      } else {
        onMetadataUpdate(
          item,
          {
            color: buildOptimisticColorInfo(prevMeta.color, nextBucket),
            colorOverridden: true,
          },
          "color",
        );
        // Quietly refresh only the color fields from bridge so hex/hue/lightness matches Python exactly.
        void onReenrichItem(item, "color");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save color override.";
      onError(msg);
    } finally {
      setFieldSaving(key, false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Controls */}
      <div className="shrink-0 space-y-2.5 border-b border-white/[0.07] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="storefront-select" className="text-[11px] font-medium text-neutral-400">
            App Store region
          </label>
          <select
            id="storefront-select"
            value={storefront}
            onChange={(event) => onStorefrontChange(event.target.value)}
            className="rounded-lg border border-white/10 bg-black/50 px-2 py-1 text-[11px] text-neutral-200 outline-none focus:border-sky-400/60"
          >
            {STOREFRONTS.map((sf) => (
              <option key={sf.code} value={sf.code} className="bg-neutral-900 text-neutral-100">
                {sf.label}
              </option>
            ))}
          </select>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search apps, bundle ID, page…"
            aria-label="Search apps"
            className="w-full rounded-lg border border-white/10 bg-black/40 py-1.5 pl-8 pr-7 text-xs text-neutral-100 placeholder-neutral-500 outline-none transition focus:border-sky-400/60"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={filterMode === "all"}
            onClick={() => setFilterMode("all")}
            className={[
              "rounded-full border px-2.5 py-1 text-[11px] font-medium transition tabular-nums",
              filterMode === "all"
                ? "border-sky-400/40 bg-sky-500/20 text-sky-100"
                : "border-white/10 bg-white/[0.04] text-neutral-400 hover:text-neutral-200",
            ].join(" ")}
          >
            All ({allApps.length})
          </button>
          <button
            type="button"
            aria-pressed={filterMode === "untagged"}
            onClick={() =>
              setFilterMode((prev) => (prev === "untagged" ? "all" : "untagged"))
            }
            className={[
              "rounded-full border px-2.5 py-1 text-[11px] font-medium transition tabular-nums",
              filterMode === "untagged"
                ? "border-amber-400/40 bg-amber-500/20 text-amber-100"
                : "border-white/10 bg-white/[0.04] text-neutral-400 hover:text-neutral-200",
            ].join(" ")}
          >
            Untagged / Other ({counts.untagged})
          </button>
          {counts.overrides > 0 && (
            <button
              type="button"
              aria-pressed={filterMode === "overrides"}
              onClick={() =>
                setFilterMode((prev) => (prev === "overrides" ? "all" : "overrides"))
              }
              className={[
                "rounded-full border px-2.5 py-1 text-[11px] font-medium transition tabular-nums",
                filterMode === "overrides"
                  ? "border-purple-400/40 bg-purple-500/20 text-purple-100"
                  : "border-white/10 bg-white/[0.04] text-neutral-400 hover:text-neutral-200",
              ].join(" ")}
            >
              Overrides ({counts.overrides})
            </button>
          )}
        </div>
      </div>

      {/* App List */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {filteredApps.length === 0 ? (
          <div className="py-12 text-center text-xs text-neutral-500">
            No matching apps found.
          </div>
        ) : (
          <ul className="space-y-2">
            {filteredApps.map(({ item, locationLabel }) => {
              const meta = metadata[item.id] ?? {
                ...DEFAULT_FALLBACK_METADATA,
                isApple: Boolean(item.bundleId?.startsWith("com.apple.")),
              };
              const hasCategoryOverride = meta.categorySource === "override";
              const isCustomOpen = customCategoryForId === item.id;
              const isSavingCategory = savingKeys.has(`${item.id}:category`);
              const isSavingColor = savingKeys.has(`${item.id}:color`);
              const isSaving = isSavingCategory || isSavingColor;
              const isEditable = item.bundleId !== null;

              return (
                <li
                  key={item.id}
                  className={[
                    "rounded-2xl border border-white/[0.07] bg-white/[0.025] p-2.5 transition hover:border-white/12",
                    isSaving ? "opacity-75" : "",
                  ].join(" ")}
                >
                  <div className="flex items-start gap-2.5">
                    <AppRowIcon
                      url={client.iconUrl(udid, item.id, iconVersionForItem(item, iconRevision))}
                      name={item.displayName}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-white">
                          {item.displayName}
                        </span>
                        {(hasCategoryOverride || meta.colorOverridden) && (
                          <span className="shrink-0 rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-amber-200">
                            Override
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[10px] text-neutral-400">
                        {locationLabel}
                      </p>
                    </div>
                  </div>

                  {isEditable ? (
                    <div className="mt-2.5 space-y-1.5">
                      {/* Category Row */}
                      {isCustomOpen ? (
                        <form
                          className="flex items-center gap-1"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const trimmed = customCategoryValue.trim();
                            setCustomCategoryForId(null);
                            if (trimmed) {
                              void handleCategoryChange(item, trimmed);
                            }
                          }}
                        >
                          <input
                            type="text"
                            autoFocus
                            value={customCategoryValue}
                            onChange={(event) => setCustomCategoryValue(event.target.value)}
                            placeholder="Custom category…"
                            className="min-w-0 flex-1 rounded-md border border-sky-400/50 bg-black/50 px-2 py-1 text-[11px] text-white outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded-md bg-sky-500 px-2 py-1 text-[10px] font-semibold text-white hover:bg-sky-400"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setCustomCategoryForId(null)}
                            className="rounded-md border border-white/10 px-1.5 py-1 text-[10px] text-neutral-400 hover:text-white"
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Category for ${item.displayName}`}
                            value={meta.category}
                            disabled={isSavingCategory}
                            onChange={(event) => {
                              const val = event.target.value;
                              if (val === "__custom__") {
                                setCustomCategoryForId(item.id);
                                setCustomCategoryValue(meta.category === "Other" ? "" : meta.category);
                              } else {
                                void handleCategoryChange(item, val);
                              }
                            }}
                            className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/40 px-2 py-1 text-[11px] text-neutral-200 outline-none focus:border-sky-400/60"
                          >
                            {categoryChoices.map((cat) => (
                              <option key={cat} value={cat} className="bg-neutral-900">
                                {cat}
                              </option>
                            ))}
                            <option value="__custom__" className="bg-neutral-900 text-sky-300">
                              Custom…
                            </option>
                          </select>
                          {hasCategoryOverride && (
                            <button
                              type="button"
                              title="Reset category override"
                              aria-label={`Reset category for ${item.displayName}`}
                              disabled={isSavingCategory}
                              onClick={() => void handleCategoryChange(item, null)}
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-amber-400/30 bg-amber-500/10 text-amber-200 transition hover:bg-amber-500/20"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}

                      {/* Color Row */}
                      <div className="flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 rounded-full border border-white/20 shadow-inner"
                          style={{ backgroundColor: meta.color.hexColor }}
                          title={meta.color.hexColor}
                        />
                        <select
                          aria-label={`Color bucket for ${item.displayName}`}
                          value={meta.color.bucket}
                          disabled={isSavingColor}
                          onChange={(event) =>
                            void handleColorChange(item, event.target.value as ColorBucket)
                          }
                          className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/40 px-2 py-1 text-[11px] text-neutral-200 outline-none focus:border-sky-400/60"
                        >
                          {COLOR_BUCKETS.map((bucket) => (
                            <option key={bucket} value={bucket} className="bg-neutral-900">
                              {bucket}
                            </option>
                          ))}
                        </select>
                        {meta.colorOverridden && (
                          <button
                            type="button"
                            title="Reset color override"
                            aria-label={`Reset color for ${item.displayName}`}
                            disabled={isSavingColor}
                            onClick={() => void handleColorChange(item, null)}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-amber-400/30 bg-amber-500/10 text-amber-200 transition hover:bg-amber-500/20"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="mt-2 text-[10px] text-neutral-500">
                      Web Clip — overrides unavailable
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
