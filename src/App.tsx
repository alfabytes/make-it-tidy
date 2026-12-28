import { AlertCircle, Archive, CheckCircle2, Grid2X2, Wand2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApplyModal } from "./components/ApplyModal";
import { AppsInspector } from "./components/AppsInspector";
import { AutoTidyPanel } from "./components/AutoTidyPanel";
import { BackupsPanel } from "./components/BackupsPanel";
import { Canvas } from "./components/Canvas";
import { ConnectionScreen } from "./components/ConnectionScreen";
import { TopBar } from "./components/TopBar";
import { initBridgeClient, type BridgeClient } from "./lib/bridgeClient";
import { computeLayoutDiff, type LayoutDiff } from "./state/diff";
import { editorReducer, initialEditorState } from "./state/editorReducer";
import type {
  AppItem,
  AppMetadata,
  ApplyResponse,
  BackupMeta,
  ConnectionType,
  DeviceSummary,
  EnrichItemInput,
  LayoutModel,
  PageItem,
} from "./state/types";

type SidebarTab = "tidy" | "apps" | "backups";
type MetadataPatch = Partial<
  Pick<AppMetadata, "category" | "categorySource" | "color" | "colorOverridden">
>;

const AUTO_PULL_RETRY_COOLDOWN_MS = 4000;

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

interface ToastMessage {
  id: number;
  kind: "info" | "error" | "success";
  text: string;
}

const EMPTY_DIFF: LayoutDiff = {
  hasChanges: false,
  pagesBefore: 0,
  pagesAfter: 0,
  foldersBefore: 0,
  foldersAfter: 0,
  appsMoved: 0,
  overCapacityPages: [],
  intermediateEmptyPages: [],
  canReorderPage: () => false,
  canRemovePage: () => false,
};

function flattenApps(layout: LayoutModel): EnrichItemInput[] {
  const inputs: EnrichItemInput[] = [];
  const scan = (items: PageItem[]) => {
    for (const item of items) {
      if (item.type === "app") {
        inputs.push({
          id: item.id,
          bundleId: item.bundleId,
          displayName: item.displayName,
          iconModDate: item.iconModDate,
          rawKey: item.rawKey,
        });
      } else {
        for (const app of item.apps) {
          inputs.push({
            id: app.id,
            bundleId: app.bundleId,
            displayName: app.displayName,
            iconModDate: app.iconModDate,
            rawKey: app.rawKey,
          });
        }
      }
    }
  };
  scan(layout.dock);
  for (const page of layout.pages) scan(page.items);
  return inputs;
}

function readStoredStorefront(udid: string): string | null {
  try {
    const val = window.localStorage.getItem(`make-it-tidy:storefront:${udid}`);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function writeStoredStorefront(udid: string, storefront: string): void {
  try {
    window.localStorage.setItem(`make-it-tidy:storefront:${udid}`, storefront);
  } catch {
    // Ignore storage quota/access errors.
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

export default function App() {
  const [client, setClient] = useState<BridgeClient | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [bridgeAttempt, setBridgeAttempt] = useState(0);

  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<DeviceSummary | null>(null);
  const [selectedConnection, setSelectedConnection] = useState<ConnectionType | null>(null);
  const [polling, setPolling] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<Date | null>(null);

  const [pulling, setPulling] = useState(false);
  const [wallpaperAvailable, setWallpaperAvailable] = useState(false);
  const [iconRevision, setIconRevision] = useState(0);
  const [wallpaperRevision, setWallpaperRevision] = useState(0);
  const [metadata, setMetadata] = useState<Record<string, AppMetadata>>({});
  const [enriching, setEnriching] = useState(false);
  const [enrichTotal, setEnrichTotal] = useState(0);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [storefront, setStorefront] = useState("id");

  const [backups, setBackups] = useState<BackupMeta[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);

  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("tidy");
  const [applyModal, setApplyModal] = useState<
    { mode: "apply" } | { mode: "restore"; backup: BackupMeta } | null
  >(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const [editorState, dispatch] = useReducer(editorReducer, initialEditorState);

  const pullGenRef = useRef(0);
  const enrichGenRef = useRef(0);
  const fieldSeqCounterRef = useRef(0);
  const categorySeqByItemRef = useRef<Map<string, number>>(new Map());
  const colorSeqByItemRef = useRef<Map<string, number>>(new Map());
  const selectedDeviceRef = useRef<DeviceSummary | null>(null);
  const autoPullStateRef = useRef<{
    udid: string;
    failedAt: number | null;
    inFlight: boolean;
  } | null>(null);
  const mismatchReadbackRef = useRef<LayoutModel | null>(null);
  const draftRef = useRef<LayoutModel | null>(null);
  const pollInFlightRef = useRef(false);
  const pendingWidgetSlotsRef = useRef<Record<string, number>>({});
  const widgetSaveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  draftRef.current = editorState.draft;
  selectedDeviceRef.current = selectedDevice;

  const showToast = useCallback((kind: ToastMessage["kind"], text: string) => {
    setToast({ id: Date.now(), kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, kind === "error" ? 5000 : 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (widgetSaveTimerRef.current !== null) window.clearTimeout(widgetSaveTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Initialize BridgeClient once (and on Retry if bridge startup failed).
  useEffect(() => {
    let cancelled = false;
    setBridgeError(null);
    initBridgeClient()
      .then((nextClient) => {
        if (cancelled) return;
        setClient(nextClient);
      })
      .catch((err) => {
        if (cancelled) return;
        setBridgeError(err instanceof Error ? err.message : "Failed to initialize local bridge.");
      });
    return () => {
      cancelled = true;
    };
  }, [bridgeAttempt]);

  const loadBackups = useCallback(
    async (bridge: BridgeClient, udid: string, gen = pullGenRef.current) => {
      setBackupsLoading(true);
      try {
        const list = await bridge.listBackups(udid);
        if (pullGenRef.current !== gen) return;
        setBackups(list);
      } catch (err) {
        if (pullGenRef.current !== gen) return;
        showToast(
          "error",
          err instanceof Error ? err.message : "Could not load backup snapshots.",
        );
      } finally {
        if (pullGenRef.current === gen) {
          setBackupsLoading(false);
        }
      }
    },
    [showToast],
  );

  const runEnrich = useCallback(
    async (
      bridge: BridgeClient,
      udid: string,
      layout: LayoutModel,
      connectionType: ConnectionType,
      pullGen: number,
      explicitStorefront?: string | null,
    ) => {
      const enrichGen = enrichGenRef.current + 1;
      enrichGenRef.current = enrichGen;
      const startFieldSeq = fieldSeqCounterRef.current;
      const inputs = flattenApps(layout);
      setEnrichTotal(inputs.length);
      setEnriching(true);
      setEnrichError(null);
      try {
        const nextMeta = await bridge.enrichDevice(udid, inputs, {
          storefront: explicitStorefront ?? undefined,
          connectionType,
        });
        if (pullGenRef.current !== pullGen || enrichGenRef.current !== enrichGen) return;
        setIconRevision((r) => r + 1);
        setMetadata((prev) => {
          const merged: Record<string, AppMetadata> = { ...nextMeta };
          // Preserve any user overrides applied while this full enrichment was in flight.
          for (const [itemId, catSeq] of categorySeqByItemRef.current) {
            if (catSeq > startFieldSeq && prev[itemId]) {
              const base = merged[itemId] ?? prev[itemId];
              merged[itemId] = {
                ...base,
                category: prev[itemId].category,
                categorySource: prev[itemId].categorySource,
              };
            }
          }
          for (const [itemId, colSeq] of colorSeqByItemRef.current) {
            if (colSeq > startFieldSeq && prev[itemId]) {
              const base = merged[itemId] ?? prev[itemId];
              merged[itemId] = {
                ...base,
                color: prev[itemId].color,
                colorOverridden: prev[itemId].colorOverridden,
              };
            }
          }
          return merged;
        });
      } catch (err) {
        if (pullGenRef.current !== pullGen || enrichGenRef.current !== enrichGen) return;
        setEnrichError(
          err instanceof Error ? err.message : "Failed to enrich app metadata.",
        );
      } finally {
        if (pullGenRef.current === pullGen && enrichGenRef.current === enrichGen) {
          setEnriching(false);
        }
      }
    },
    [],
  );

  const pullFromDevice = useCallback(
    async (bridge: BridgeClient, device: DeviceSummary, connectionType: ConnectionType) => {
      if (widgetSaveTimerRef.current !== null) {
        window.clearTimeout(widgetSaveTimerRef.current);
        widgetSaveTimerRef.current = null;
      }
      pendingWidgetSlotsRef.current = {};
      const gen = pullGenRef.current + 1;
      pullGenRef.current = gen;
      // Invalidate any in-flight enrichment from the prior pull/device immediately.
      enrichGenRef.current += 1;
      setEnriching(false);
      setEnrichError(null);
      if (selectedDeviceRef.current?.udid !== device.udid) {
        setBackups([]);
      }
      autoPullStateRef.current = { udid: device.udid, failedAt: null, inFlight: true };
      setPulling(true);
      setConnectError(null);
      const storedStorefront = readStoredStorefront(device.udid);
      setStorefront(storedStorefront ?? "id");
      try {
        const pulled = await bridge.pullDevice(device.udid, connectionType);
        if (pullGenRef.current !== gen) return;
        autoPullStateRef.current = { udid: pulled.device.udid, failedAt: null, inFlight: false };
        setSelectedDevice(pulled.device);
        setSelectedConnection(connectionType);
        setWallpaperAvailable(pulled.wallpaperAvailable);
        setWallpaperRevision((r) => r + 1);
        dispatch({ type: "LOAD_LIVE", layout: pulled.layout });
        categorySeqByItemRef.current.clear();
        colorSeqByItemRef.current.clear();
        setMetadata({});
        void loadBackups(bridge, pulled.device.udid, gen);
        void runEnrich(
          bridge,
          pulled.device.udid,
          pulled.layout,
          connectionType,
          gen,
          storedStorefront,
        );
      } catch (err) {
        if (pullGenRef.current !== gen) return;
        autoPullStateRef.current = { udid: device.udid, failedAt: Date.now(), inFlight: false };
        const message =
          err instanceof Error ? err.message : "Could not read layout from iPhone.";
        if (!draftRef.current) {
          setConnectError(message);
        } else {
          showToast("error", message);
        }
      } finally {
        if (pullGenRef.current === gen) {
          setPulling(false);
        }
      }
    },
    [loadBackups, runEnrich, showToast],
  );

  const pollDevices = useCallback(
    async (bridge: BridgeClient, allowAutoSelect: boolean) => {
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      setPolling(true);
      try {
        const list = await bridge.listDevices();
        setDevices(list);
        setLastCheckedAt(new Date());
        if (list.length === 0) {
          if (!draftRef.current) {
            autoPullStateRef.current = null;
            setConnectError(null);
          }
          return;
        }
        if (allowAutoSelect && !selectedDeviceRef.current) {
          const target = list[0];
          const prev = autoPullStateRef.current;
          const isNewDevice = !prev || prev.udid !== target.udid;
          const isRetryDue =
            prev !== null &&
            prev.udid === target.udid &&
            !prev.inFlight &&
            prev.failedAt !== null &&
            Date.now() - prev.failedAt >= AUTO_PULL_RETRY_COOLDOWN_MS;
          if (isNewDevice || isRetryDue) {
            void pullFromDevice(bridge, target, target.connectionType);
          }
        }
      } catch (err) {
        if (!draftRef.current) {
          setConnectError(
            err instanceof Error ? err.message : "Failed to check for connected devices.",
          );
        }
      } finally {
        pollInFlightRef.current = false;
        setPolling(false);
      }
    },
    [pullFromDevice],
  );

  const isConnected = selectedDevice !== null && editorState.draft !== null;

  // Poll every 2s while disconnected; gentle 5s refresh while connected to keep device switcher fresh.
  useEffect(() => {
    if (!client) return;
    if (!isConnected) {
      void pollDevices(client, true);
    }
    const interval = window.setInterval(
      () => {
        void pollDevices(client, !isConnected);
      },
      isConnected ? 5000 : 2000,
    );
    return () => window.clearInterval(interval);
  }, [client, isConnected, pollDevices]);

  // Global keyboard shortcuts: Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Escape to clear selection.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (applyModal) return;

      const isMod = event.metaKey || event.ctrlKey;
      if (isMod && event.key.toLowerCase() === "z") {
        if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
          return;
        }
        event.preventDefault();
        if (event.shiftKey) {
          dispatch({ type: "REDO" });
        } else {
          dispatch({ type: "UNDO" });
        }
        return;
      }

      if (event.key === "Escape") {
        if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
          return;
        }
        if (editorState.openFolderId !== null) return;
        if (editorState.selectedIds.length > 0) {
          dispatch({ type: "SET_SELECTION", ids: [] });
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [applyModal, editorState.openFolderId, editorState.selectedIds.length]);

  const diff = useMemo(() => {
    if (!editorState.liveLayout || !editorState.draft) return EMPTY_DIFF;
    return computeLayoutDiff(editorState.liveLayout, editorState.draft);
  }, [editorState.liveLayout, editorState.draft]);

  const handleWidgetSlotsChange = useCallback(
    (pageIndex: number, slots: number) => {
      if (!client || !selectedDevice) return;
      pendingWidgetSlotsRef.current[String(pageIndex)] = slots;
      if (widgetSaveTimerRef.current !== null) {
        window.clearTimeout(widgetSaveTimerRef.current);
      }
      const targetUdid = selectedDevice.udid;
      widgetSaveTimerRef.current = window.setTimeout(() => {
        widgetSaveTimerRef.current = null;
        const batch = { ...pendingWidgetSlotsRef.current };
        pendingWidgetSlotsRef.current = {};
        if (Object.keys(batch).length === 0) return;
        void client.saveDevicePrefs(targetUdid, { widgetSlots: batch }).catch((err) => {
          showToast(
            "error",
            err instanceof Error ? err.message : "Could not save widget slot preference.",
          );
        });
      }, 300);
    },
    [client, selectedDevice, showToast],
  );

  const handleStorefrontChange = useCallback(
    (nextStorefront: string) => {
      setStorefront(nextStorefront);
      if (!client || !selectedDevice) return;
      writeStoredStorefront(selectedDevice.udid, nextStorefront);
      void client
        .saveDevicePrefs(selectedDevice.udid, { storefront: nextStorefront })
        .catch((err) => {
          showToast(
            "error",
            err instanceof Error ? err.message : "Failed to save storefront preference.",
          );
        });
      const currentDraft = draftRef.current;
      if (currentDraft) {
        const gen = pullGenRef.current;
        void runEnrich(
          client,
          selectedDevice.udid,
          currentDraft,
          selectedConnection ?? selectedDevice.connectionType,
          gen,
          nextStorefront,
        );
      }
    },
    [client, selectedDevice, selectedConnection, runEnrich, showToast],
  );

  const handleMetadataUpdate = useCallback(
    (item: AppItem, patch: MetadataPatch, field: "category" | "color") => {
      const seq = fieldSeqCounterRef.current + 1;
      fieldSeqCounterRef.current = seq;
      if (field === "category") {
        categorySeqByItemRef.current.set(item.id, seq);
      } else {
        colorSeqByItemRef.current.set(item.id, seq);
      }
      setMetadata((prev) => {
        const base = prev[item.id] ?? {
          ...DEFAULT_FALLBACK_METADATA,
          isApple: Boolean(item.bundleId?.startsWith("com.apple.")),
        };
        return {
          ...prev,
          [item.id]: { ...base, ...patch },
        };
      });
    },
    [],
  );

  const handleReenrichItem = useCallback(
    async (item: AppItem, scope: "category" | "color") => {
      if (!client || !selectedDevice) return;
      const pullGen = pullGenRef.current;
      const enrichGen = enrichGenRef.current;
      const seq = fieldSeqCounterRef.current + 1;
      fieldSeqCounterRef.current = seq;
      if (scope === "category") {
        categorySeqByItemRef.current.set(item.id, seq);
      } else {
        colorSeqByItemRef.current.set(item.id, seq);
      }
      try {
        const result = await client.enrichDevice(
          selectedDevice.udid,
          [
            {
              id: item.id,
              bundleId: item.bundleId,
              displayName: item.displayName,
              iconModDate: item.iconModDate,
              rawKey: item.rawKey,
            },
          ],
          {
            storefront,
            connectionType: selectedConnection ?? selectedDevice.connectionType,
          },
        );
        if (pullGenRef.current !== pullGen || enrichGenRef.current !== enrichGen) return;
        const updated = result[item.id];
        if (!updated) return;
        setIconRevision((r) => r + 1);
        if (scope === "category") {
          if (categorySeqByItemRef.current.get(item.id) !== seq) return;
          setMetadata((prev) => {
            const base = prev[item.id] ?? updated;
            return {
              ...prev,
              [item.id]: {
                ...base,
                category: updated.category,
                categorySource: updated.categorySource,
              },
            };
          });
        } else {
          if (colorSeqByItemRef.current.get(item.id) !== seq) return;
          setMetadata((prev) => {
            const base = prev[item.id] ?? updated;
            return {
              ...prev,
              [item.id]: {
                ...base,
                color: updated.color,
                colorOverridden: updated.colorOverridden,
              },
            };
          });
        }
      } catch (err) {
        if (pullGenRef.current !== pullGen || enrichGenRef.current !== enrichGen) return;
        showToast(
          "error",
          err instanceof Error ? err.message : "Could not refresh app metadata.",
        );
      }
    },
    [client, selectedDevice, selectedConnection, storefront, showToast],
  );

  const handleSelectDevice = useCallback(
    (udid: string, connectionType: ConnectionType) => {
      if (!client) return;
      const target = devices.find((d) => d.udid === udid);
      if (!target) return;
      void pullFromDevice(client, target, connectionType);
    },
    [client, devices, pullFromDevice],
  );

  const handleRetryConnect = useCallback(() => {
    if (!client) {
      setBridgeAttempt((n) => n + 1);
      return;
    }
    autoPullStateRef.current = null;
    void pollDevices(client, true);
  }, [client, pollDevices]);

  const handleSetWidgetPagesLocked = useCallback(
    (locked: boolean) => {
      const currentDraft = draftRef.current;
      if (!currentDraft) return;
      for (const page of currentDraft.pages) {
        if (page.reservedWidgetSlots > 0 && page.locked !== locked) {
          dispatch({ type: "TOGGLE_PAGE_LOCK", pageIndex: page.index });
        }
      }
    },
    [],
  );

  const handleCreateBackup = useCallback(
    async (label: string | null) => {
      if (!client || !selectedDevice) return;
      const gen = pullGenRef.current;
      const targetUdid = selectedDevice.udid;
      const conn = selectedConnection ?? selectedDevice.connectionType;
      try {
        await client.createBackup(targetUdid, label, conn);
        if (pullGenRef.current !== gen) return;
        showToast("success", label ? `Saved snapshot "${label}".` : "Saved manual snapshot.");
        await loadBackups(client, targetUdid, gen);
      } catch (err) {
        if (pullGenRef.current !== gen) return;
        showToast("error", err instanceof Error ? err.message : "Failed to save backup.");
      }
    },
    [client, selectedDevice, selectedConnection, loadBackups, showToast],
  );

  const handlePreviewBackup = useCallback(
    async (backup: BackupMeta) => {
      if (!client || !selectedDevice) return;
      const gen = pullGenRef.current;
      const targetUdid = selectedDevice.udid;
      const conn = selectedConnection ?? selectedDevice.connectionType;
      try {
        const preview = await client.previewBackup(targetUdid, backup.id, conn);
        if (pullGenRef.current !== gen) return;
        dispatch({
          type: "APPLY_DRAFT_SNAPSHOT",
          layout: preview.layout,
          previewingBackupId: backup.id,
          missingBackupIds: preview.missingIds,
        });
        showToast(
          "info",
          preview.missingIds.length > 0
            ? `Previewing backup (${preview.missingIds.length} missing apps flagged).`
            : "Previewing backup in editor.",
        );
      } catch (err) {
        if (pullGenRef.current !== gen) return;
        showToast("error", err instanceof Error ? err.message : "Failed to preview backup.");
      }
    },
    [client, selectedDevice, selectedConnection, showToast],
  );

  const handleApplyMismatch = useCallback(
    (result: ApplyResponse) => {
      mismatchReadbackRef.current = result.readbackLayout;
      if (client && selectedDevice) {
        void loadBackups(client, selectedDevice.udid, pullGenRef.current);
      }
    },
    [client, selectedDevice, loadBackups],
  );

  const handleApplyClose = useCallback(() => {
    const mismatchReadback = mismatchReadbackRef.current;
    mismatchReadbackRef.current = null;
    setApplyModal(null);
    if (mismatchReadback) {
      dispatch({ type: "LOAD_LIVE", layout: mismatchReadback });
      if (client && selectedDevice) {
        const gen = pullGenRef.current;
        void runEnrich(
          client,
          selectedDevice.udid,
          mismatchReadback,
          selectedConnection ?? selectedDevice.connectionType,
          gen,
          readStoredStorefront(selectedDevice.udid),
        );
      }
    }
  }, [client, selectedDevice, selectedConnection, runEnrich]);

  const handleApplySuccess = useCallback(
    (readbackLayout: LayoutModel) => {
      mismatchReadbackRef.current = null;
      setApplyModal(null);
      dispatch({ type: "LOAD_LIVE", layout: readbackLayout });
      showToast("success", "iPhone layout updated and verified.");
      if (client && selectedDevice) {
        const gen = pullGenRef.current;
        void loadBackups(client, selectedDevice.udid, gen);
        void runEnrich(
          client,
          selectedDevice.udid,
          readbackLayout,
          selectedConnection ?? selectedDevice.connectionType,
          gen,
          readStoredStorefront(selectedDevice.udid),
        );
      }
    },
    [client, selectedDevice, selectedConnection, loadBackups, runEnrich, showToast],
  );

  const previewingBackupLabel = useMemo(() => {
    const id = editorState.previewingBackupId;
    if (!id) return null;
    const match = backups.find((b) => b.id === id);
    if (!match) return id;
    if (match.label) return match.label;
    const date = new Date(match.createdAt);
    return Number.isNaN(date.getTime()) ? match.id : date.toLocaleString();
  }, [editorState.previewingBackupId, backups]);

  if (!client || !selectedDevice || !editorState.draft) {
    return (
      <ConnectionScreen
        polling={polling || pulling}
        error={connectError}
        bridgeError={bridgeError}
        lastCheckedAt={lastCheckedAt}
        onRetry={handleRetryConnect}
      />
    );
  }

  const activeConnection: ConnectionType = selectedConnection ?? selectedDevice.connectionType;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#0c0d10] text-neutral-100">
      <TopBar
        devices={devices}
        selectedDevice={selectedDevice}
        selectedConnection={activeConnection}
        onSelectDevice={handleSelectDevice}
        onPull={() => void pullFromDevice(client, selectedDevice, activeConnection)}
        pulling={pulling}
        diff={diff}
        canUndo={editorState.undoStack.length > 0}
        canRedo={editorState.redoStack.length > 0}
        onUndo={() => dispatch({ type: "UNDO" })}
        onRedo={() => dispatch({ type: "REDO" })}
        enriching={enriching}
        enrichTotal={enrichTotal}
        enrichError={enrichError}
        previewingBackupLabel={previewingBackupLabel}
        onExitBackupPreview={() => dispatch({ type: "RESET_TO_LIVE" })}
        onOpenApply={() => setApplyModal({ mode: "apply" })}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Visual Canvas */}
        <main className="min-w-0 flex-1 overflow-hidden">
          <Canvas
            state={editorState}
            diff={diff}
            metadata={metadata}
            udid={selectedDevice.udid}
            client={client}
            iconRevision={iconRevision}
            wallpaperRevision={wallpaperRevision}
            wallpaperAvailable={wallpaperAvailable}
            dispatch={dispatch}
            onWidgetSlotsChange={handleWidgetSlotsChange}
          />
        </main>

        {/* Right Studio Sidebar */}
        <aside
          aria-label="Studio sidebar"
          className="flex w-[320px] shrink-0 flex-col border-l border-white/[0.08] bg-neutral-950/75 backdrop-blur-2xl"
        >
          {/* Sidebar Tabs */}
          <div
            role="tablist"
            aria-label="Sidebar panels"
            className="grid shrink-0 grid-cols-3 gap-1 border-b border-white/[0.07] p-2"
          >
            {(
              [
                { id: "tidy", label: "Tidy", icon: Wand2 },
                { id: "apps", label: "Apps", icon: Grid2X2 },
                { id: "backups", label: "Backups", icon: Archive },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = sidebarTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSidebarTab(tab.id)}
                  className={[
                    "inline-flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-medium transition",
                    active
                      ? "border border-white/12 bg-white/10 text-white shadow-sm"
                      : "border border-transparent text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200",
                  ].join(" ")}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {sidebarTab === "tidy" && (
              <AutoTidyPanel
                layout={editorState.draft}
                metadata={metadata}
                udid={selectedDevice.udid}
                client={client}
                enriching={enriching}
                onPreviewApplied={(nextLayout, modeLabel) => {
                  dispatch({ type: "APPLY_DRAFT_SNAPSHOT", layout: nextLayout });
                  showToast("info", `Previewed ${modeLabel} — press ⌘Z to undo.`);
                }}
                onToggleDockLock={() => dispatch({ type: "TOGGLE_DOCK_LOCK" })}
                onTogglePageLock={(pageIndex) =>
                  dispatch({ type: "TOGGLE_PAGE_LOCK", pageIndex })
                }
                onSetWidgetPagesLocked={handleSetWidgetPagesLocked}
                onError={(msg) => showToast("error", msg)}
              />
            )}

            {sidebarTab === "apps" && (
              <AppsInspector
                layout={editorState.draft}
                metadata={metadata}
                udid={selectedDevice.udid}
                client={client}
                iconRevision={iconRevision}
                storefront={storefront}
                onStorefrontChange={handleStorefrontChange}
                onMetadataUpdate={handleMetadataUpdate}
                onReenrichItem={handleReenrichItem}
                onError={(msg) => showToast("error", msg)}
              />
            )}

            {sidebarTab === "backups" && (
              <BackupsPanel
                backups={backups}
                loading={backupsLoading}
                previewingBackupId={editorState.previewingBackupId}
                onCreateBackup={handleCreateBackup}
                onPreviewBackup={handlePreviewBackup}
                onRestoreBackup={(backup) => setApplyModal({ mode: "restore", backup })}
                onRefresh={() => void loadBackups(client, selectedDevice.udid)}
              />
            )}
          </div>
        </aside>
      </div>

      {/* Apply / Restore Modal */}
      {applyModal && (
        <ApplyModal
          mode={applyModal.mode}
          udid={selectedDevice.udid}
          client={client}
          draftLayout={editorState.draft}
          backup={applyModal.mode === "restore" ? applyModal.backup : null}
          connectionType={activeConnection}
          onClose={handleApplyClose}
          onSuccessReload={handleApplySuccess}
          onMismatch={handleApplyMismatch}
        />
      )}

      {/* Non-blocking Toast */}
      {toast && (
        <div
          role={toast.kind === "error" ? "alert" : "status"}
          className={[
            "fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-2xl",
            toast.kind === "error"
              ? "border-rose-500/40 bg-rose-950/90 text-rose-100"
              : toast.kind === "success"
                ? "border-emerald-400/35 bg-emerald-950/90 text-emerald-100"
                : "border-white/15 bg-neutral-900/95 text-neutral-100",
          ].join(" ")}
        >
          {toast.kind === "error" ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
          ) : toast.kind === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
          ) : (
            <Wand2 className="h-4 w-4 shrink-0 text-sky-300" />
          )}
          <span className="min-w-0 flex-1 leading-snug">{toast.text}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
            className="shrink-0 text-neutral-400 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
