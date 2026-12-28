import { invoke } from "@tauri-apps/api/core";
import type {
  ApplyResponse,
  AppMetadata,
  BackupMeta,
  BackupPreviewResponse,
  BridgeConfig,
  ConnectionType,
  DevicePrefsInput,
  DeviceSummary,
  EnrichItemInput,
  LayoutModel,
  OverrideInput,
  PreviewApplyResponse,
  PullResponse,
  TidyOptions,
  ValidationResult,
} from "../state/types";

interface ListDevicesResponse {
  devices: DeviceSummary[];
}

interface EnrichResponse {
  metadata: Record<string, AppMetadata>;
}

interface TidyResponse {
  layout: LayoutModel;
}

interface ListBackupsResponse {
  backups: BackupMeta[];
}

interface OkResponse {
  ok: boolean;
}

interface ErrorPayload {
  error?: string;
  validation?: ValidationResult;
}

export class BridgeError extends Error {
  readonly status: number;
  readonly validation?: ValidationResult;

  constructor(message: string, status: number, validation?: ValidationResult) {
    super(message);
    this.name = "BridgeError";
    this.status = status;
    this.validation = validation;
  }
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function readDevBridgeConfig(): BridgeConfig {
  const rawPort = import.meta.env.VITE_BRIDGE_PORT;
  const rawToken = import.meta.env.VITE_BRIDGE_TOKEN;
  const port = Number(rawPort);
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !token) {
    throw new Error(
      "Bridge configuration unavailable: run inside Tauri or set VITE_BRIDGE_PORT and VITE_BRIDGE_TOKEN.",
    );
  }
  return { port, token };
}

export async function initBridgeClient(): Promise<BridgeClient> {
  const config = isTauriRuntime()
    ? await invoke<BridgeConfig>("get_bridge_config")
    : readDevBridgeConfig();
  return new BridgeClient(config);
}

export class BridgeClient {
  readonly port: number;
  readonly token: string;
  private readonly baseUrl: string;

  constructor(config: BridgeConfig) {
    if (!Number.isInteger(config.port) || config.port <= 0 || config.port > 65535) {
      throw new Error(`Invalid bridge port: ${config.port}`);
    }
    if (!config.token || !config.token.trim()) {
      throw new Error("Bridge token must be non-empty.");
    }
    this.port = config.port;
    this.token = config.token;
    this.baseUrl = `http://127.0.0.1:${config.port}`;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const response = await fetch(`${this.baseUrl}${path}`, init);
    if (!response.ok) {
      let message = `Bridge request failed with HTTP ${response.status}`;
      let validation: ValidationResult | undefined;
      try {
        const errBody = (await response.json()) as ErrorPayload;
        if (typeof errBody.error === "string" && errBody.error.trim()) {
          message = errBody.error;
        }
        if (errBody.validation) {
          validation = errBody.validation;
        }
      } catch {
        // Ignore non-JSON error body and use HTTP status message.
      }
      throw new BridgeError(message, response.status, validation);
    }
    return (await response.json()) as T;
  }

  async listDevices(): Promise<DeviceSummary[]> {
    const res = await this.requestJson<ListDevicesResponse>("GET", "/api/devices");
    return res.devices;
  }

  async pullDevice(
    udid: string,
    connectionType?: ConnectionType | null,
  ): Promise<PullResponse> {
    return this.requestJson<PullResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/pull`,
      connectionType !== undefined ? { connectionType } : {},
    );
  }

  async enrichDevice(
    udid: string,
    items: EnrichItemInput[],
    options?: {
      storefront?: string | null;
      connectionType?: ConnectionType | null;
    },
  ): Promise<Record<string, AppMetadata>> {
    const payload: Record<string, unknown> = { items };
    if (options?.storefront !== undefined) {
      payload.storefront = options.storefront;
    }
    if (options?.connectionType !== undefined) {
      payload.connectionType = options.connectionType;
    }
    const res = await this.requestJson<EnrichResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/enrich`,
      payload,
    );
    return res.metadata;
  }

  async previewTidy(
    udid: string,
    layout: LayoutModel,
    metadata: Record<string, AppMetadata>,
    options: TidyOptions,
  ): Promise<LayoutModel> {
    const res = await this.requestJson<TidyResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/tidy`,
      { layout, metadata, options },
    );
    return res.layout;
  }

  async previewApply(
    udid: string,
    layout: LayoutModel,
    connectionType?: ConnectionType | null,
  ): Promise<PreviewApplyResponse> {
    const payload: Record<string, unknown> = { layout };
    if (connectionType !== undefined) {
      payload.connectionType = connectionType;
    }
    return this.requestJson<PreviewApplyResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/preview-apply`,
      payload,
    );
  }

  async applyLayout(
    udid: string,
    layout: LayoutModel,
    connectionType?: ConnectionType | null,
  ): Promise<ApplyResponse> {
    const payload: Record<string, unknown> = { layout };
    if (connectionType !== undefined) {
      payload.connectionType = connectionType;
    }
    return this.requestJson<ApplyResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/apply`,
      payload,
    );
  }

  async listBackups(udid: string): Promise<BackupMeta[]> {
    const res = await this.requestJson<ListBackupsResponse>(
      "GET",
      `/api/devices/${encodeURIComponent(udid)}/backups`,
    );
    return res.backups;
  }

  async createBackup(
    udid: string,
    label?: string | null,
    connectionType?: ConnectionType | null,
  ): Promise<BackupMeta> {
    const payload: Record<string, unknown> = {};
    if (label !== undefined) {
      payload.label = label;
    }
    if (connectionType !== undefined) {
      payload.connectionType = connectionType;
    }
    return this.requestJson<BackupMeta>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/backups`,
      payload,
    );
  }

  async previewBackup(
    udid: string,
    backupId: string,
    connectionType?: ConnectionType | null,
  ): Promise<BackupPreviewResponse> {
    const query = connectionType
      ? `?connectionType=${encodeURIComponent(connectionType)}`
      : "";
    return this.requestJson<BackupPreviewResponse>(
      "GET",
      `/api/devices/${encodeURIComponent(udid)}/backups/${encodeURIComponent(backupId)}/preview${query}`,
    );
  }

  async previewRestore(
    udid: string,
    backupId: string,
    connectionType?: ConnectionType | null,
  ): Promise<PreviewApplyResponse> {
    return this.requestJson<PreviewApplyResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/backups/${encodeURIComponent(backupId)}/preview-restore`,
      connectionType !== undefined ? { connectionType } : {},
    );
  }

  async restoreBackup(
    udid: string,
    backupId: string,
    connectionType?: ConnectionType | null,
  ): Promise<ApplyResponse> {
    return this.requestJson<ApplyResponse>(
      "POST",
      `/api/devices/${encodeURIComponent(udid)}/backups/${encodeURIComponent(backupId)}/restore`,
      connectionType !== undefined ? { connectionType } : {},
    );
  }

  async setOverride(bundleId: string, override: OverrideInput): Promise<OkResponse> {
    return this.requestJson<OkResponse>(
      "PUT",
      `/api/overrides/${encodeURIComponent(bundleId)}`,
      override,
    );
  }

  async saveDevicePrefs(udid: string, prefs: DevicePrefsInput): Promise<OkResponse> {
    return this.requestJson<OkResponse>(
      "PUT",
      `/api/devices/${encodeURIComponent(udid)}/prefs`,
      prefs,
    );
  }

  iconUrl(udid: string, itemId: string, version?: string | number): string {
    const suffix = version !== undefined ? `&v=${encodeURIComponent(String(version))}` : "";
    return `${this.baseUrl}/api/devices/${encodeURIComponent(udid)}/icons/${encodeURIComponent(itemId)}?token=${encodeURIComponent(this.token)}${suffix}`;
  }

  wallpaperUrl(udid: string, version?: string | number): string {
    const suffix = version !== undefined ? `&v=${encodeURIComponent(String(version))}` : "";
    return `${this.baseUrl}/api/devices/${encodeURIComponent(udid)}/wallpaper?token=${encodeURIComponent(this.token)}${suffix}`;
  }
}
