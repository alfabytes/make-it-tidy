import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient, BridgeError } from "../bridgeClient";

describe("BridgeClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("attaches Bearer token and unwraps listDevices response", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          devices: [
            {
              udid: "00008110-001",
              name: "iPhone 13 Pro",
              productType: "iPhone14,2",
              productVersion: "27.2.1",
              connectionType: "USB",
              availableConnections: ["USB"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const client = new BridgeClient({ port: 54321, token: "secret-tok" });
    const devices = await client.listDevices();

    expect(devices).toHaveLength(1);
    expect(devices[0].name).toBe("iPhone 13 Pro");
    expect(fetchSpy).toHaveBeenCalledWith("http://127.0.0.1:54321/api/devices", {
      method: "GET",
      headers: { Authorization: "Bearer secret-tok" },
    });
  });

  it("encodes query token and path segments in iconUrl and wallpaperUrl", () => {
    const client = new BridgeClient({ port: 54321, token: "a+b/c=" });
    expect(client.iconUrl("udid-1", "com.example.app")).toBe(
      "http://127.0.0.1:54321/api/devices/udid-1/icons/com.example.app?token=a%2Bb%2Fc%3D",
    );
    expect(client.iconUrl("udid-1", "com.example.app", "2026-12-28-2")).toBe(
      "http://127.0.0.1:54321/api/devices/udid-1/icons/com.example.app?token=a%2Bb%2Fc%3D&v=2026-12-28-2",
    );
    expect(client.wallpaperUrl("udid-1")).toBe(
      "http://127.0.0.1:54321/api/devices/udid-1/wallpaper?token=a%2Bb%2Fc%3D",
    );
    expect(client.wallpaperUrl("udid-1", 3)).toBe(
      "http://127.0.0.1:54321/api/devices/udid-1/wallpaper?token=a%2Bb%2Fc%3D&v=3",
    );
  });

  it("throws BridgeError with structured validation details on 400", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "Dock overflow",
          validation: {
            ok: false,
            errors: ["Dock has 5 items, exceeding dockMax (4)."],
            warnings: [],
          },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    );

    const client = new BridgeClient({ port: 54321, token: "tok" });
    const err = await client
      .applyLayout("udid-1", {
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
        pages: [],
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BridgeError);
    expect((err as BridgeError).status).toBe(400);
    expect((err as BridgeError).message).toBe("Dock overflow");
    expect((err as BridgeError).validation?.ok).toBe(false);
    expect((err as BridgeError).validation?.errors).toEqual([
      "Dock has 5 items, exceeding dockMax (4).",
    ]);
  });

  it("preserves explicit null when clearing an override without sending omitted keys", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const client = new BridgeClient({ port: 54321, token: "tok" });
    await client.setOverride("com.example.app", { category: null });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:54321/api/overrides/com.example.app",
      {
        method: "PUT",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ category: null }),
      },
    );
  });

  it("encodes optional connectionType query param for previewBackup", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          layout: {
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
            pages: [],
          },
          missingIds: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const client = new BridgeClient({ port: 54321, token: "tok" });
    await client.previewBackup("udid-1", "manual-20261228", "Network");

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:54321/api/devices/udid-1/backups/manual-20261228/preview?connectionType=Network",
      {
        method: "GET",
        headers: { Authorization: "Bearer tok" },
      },
    );
  });

  it("rejects invalid port or blank token in constructor", () => {
    expect(() => new BridgeClient({ port: 0, token: "tok" })).toThrow(/port/i);
    expect(() => new BridgeClient({ port: 70000, token: "tok" })).toThrow(/port/i);
    expect(() => new BridgeClient({ port: 54321, token: "   " })).toThrow(/token/i);
  });
});
