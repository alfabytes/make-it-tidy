export type ConnectionType = "USB" | "Network";

export type CategorySource = "override" | "builtin" | "itunes" | "fallback";

export type ColorBucket =
  | "Red"
  | "Orange"
  | "Yellow"
  | "Green"
  | "Teal"
  | "Blue"
  | "Purple"
  | "Pink"
  | "Multicolor"
  | "White & Light"
  | "Black & Dark";

export const COLOR_BUCKETS: readonly ColorBucket[] = [
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Teal",
  "Blue",
  "Purple",
  "Pink",
  "Multicolor",
  "White & Light",
  "Black & Dark",
] as const;

export type TidyMode =
  | "category"
  | "color_folders"
  | "color_rainbow"
  | "alphabetical"
  | "apple_vs_third_party"
  | "loose_only";

export type SingletonBehavior = "loose" | "other_folder";
export type SortInsideFolder = "az" | "color";
export type AlphabeticalStyle = "flat" | "letter_folders";
export type AppleThirdPartyMode = "category" | "az";
export type LooseOnlyGroupBy = "category" | "color";
export type BackupReason = "initial" | "pre-apply" | "manual";

export interface BridgeConfig {
  port: number;
  token: string;
}

export interface DeviceMetrics {
  cols: number;
  rows: number;
  maxPages: number;
  dockMax: number;
  folderCols: number;
  folderRows: number;
  folderMaxPages: number;
}

export interface AppItem {
  type: "app";
  id: string;
  bundleId: string | null;
  displayName: string;
  isWebClip: boolean;
  iconModDate: string | null;
  rawKey: string;
}

export interface FolderItem {
  type: "folder";
  id: string;
  displayName: string;
  apps: AppItem[];
}

export type PageItem = AppItem | FolderItem;

export interface PageModel {
  index: number;
  items: PageItem[];
  reservedWidgetSlots: number;
  locked: boolean;
  originalWidgetPageIndex: number | null;
}

export interface LayoutModel {
  metrics: DeviceMetrics;
  dock: PageItem[];
  dockLocked: boolean;
  pages: PageModel[];
}

export interface ColorInfo {
  bucket: ColorBucket;
  primaryHueBucket: ColorBucket;
  hexColor: string;
  hue: number | null;
  lightness: number;
  isMulticolor: boolean;
  rainbowSortKey: [number, number, number];
}

export interface AppMetadata {
  category: string;
  categorySource: CategorySource;
  color: ColorInfo;
  colorOverridden: boolean;
  isApple: boolean;
}

export interface TidyOptions {
  mode: TidyMode;
  minFolderSize: number;
  singletonBehavior: SingletonBehavior;
  sortInsideFolder: SortInsideFolder;
  mergeDuplicateFolders: boolean;
  keepMulticolorBucket: boolean;
  alphabeticalStyle: AlphabeticalStyle;
  appleThirdPartyMode: AppleThirdPartyMode;
  looseOnlyGroupBy: LooseOnlyGroupBy;
  excludeAppleApps?: boolean;
}

export interface DeviceSummary {
  udid: string;
  name: string;
  productType: string;
  productVersion: string;
  connectionType: ConnectionType;
  availableConnections: string[];
}

export interface PullResponse {
  device: DeviceSummary;
  layout: LayoutModel;
  appLibraryOnlyIds: string[];
  wallpaperAvailable: boolean;
}

export interface ReconciliationDelta {
  droppedIds: string[];
  addedIds: string[];
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface PreviewApplyResponse {
  reconciledLayout: LayoutModel;
  delta: ReconciliationDelta;
  validation: ValidationResult;
  liveLayout: LayoutModel;
  appLibraryOnlyIds: string[];
}

export interface ApplyResponse {
  verified: boolean;
  timedOutWrite: boolean;
  backupId: string;
  delta: ReconciliationDelta;
  readbackLayout: LayoutModel;
  mismatchReason: string | null;
}

export interface BackupMeta {
  id: string;
  udid: string;
  createdAt: string;
  reason: BackupReason;
  label: string | null;
  pageCount: number;
  folderCount: number;
  appCount: number;
}

export interface BackupPreviewResponse {
  layout: LayoutModel;
  missingIds: string[];
}

export interface EnrichItemInput {
  id: string;
  bundleId: string | null;
  displayName?: string;
  iconModDate: string | null;
  rawKey?: string;
}

export interface OverrideInput {
  category?: string | null;
  colorBucket?: ColorBucket | null;
}

export interface DevicePrefsInput {
  widgetSlots?: Record<string, number>;
  storefront?: string | null;
}
