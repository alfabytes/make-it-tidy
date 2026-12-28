from __future__ import annotations

import copy
import json
import subprocess
import sys
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any

import aiohttp
import pytest
from PIL import Image

from make_it_tidy.categories import CategoryResolver
from make_it_tidy.device import DeviceService
from make_it_tidy.models import DeviceMetrics, parse_icon_state
from make_it_tidy.server import create_app
from make_it_tidy.storage import AppStorage


TEST_TOKEN = "a" * 64
UDID = "00008110-TEST0001"

SAMPLE_METRICS_RAW: dict[str, int] = {
    "homeScreenIconColumns": 4,
    "homeScreenIconRows": 6,
    "homeScreenIconMaxPages": 15,
    "homeScreenIconDockMaxCount": 4,
    "homeScreenIconFolderColumns": 3,
    "homeScreenIconFolderRows": 3,
    "homeScreenIconFolderMaxPages": 15,
}


def _make_png(rgb: tuple[int, int, int]) -> bytes:
    img = Image.new("RGBA", (64, 64), (*rgb, 255))
    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _app_dict(
    bundle_id: str,
    display_name: str,
    mod_date: datetime | None = None,
) -> dict[str, Any]:
    return {
        "bundleIdentifier": bundle_id,
        "displayIdentifier": bundle_id,
        "displayName": display_name,
        "bundleVersion": "1.0.0",
        "iconModDate": mod_date or datetime(2026, 11, 1, 10, 0),
    }


def _folder_dict(name: str, apps: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "listType": "folder",
        "displayName": name,
        "iconLists": [apps[i : i + 9] for i in range(0, len(apps), 9)],
    }


@dataclass
class FakeMuxDevice:
    serial: str
    connection_type: str


class FakeSession:
    def __init__(self, client: FakeDeviceClient, conn_type: str | None) -> None:
        self._client = client
        self.connection_type = conn_type
        self.device_info = {
            "DeviceName": "Test iPhone",
            "ProductType": "iPhone16,1",
            "ProductVersion": "18.1",
            "UniqueDeviceID": client.udid,
        }

    async def get_homescreen_icon_metrics(self) -> dict[str, int]:
        self._client.calls.append("get_homescreen_icon_metrics")
        if self._client.metrics_error is not None:
            raise self._client.metrics_error
        return copy.deepcopy(self._client.metrics_raw)

    async def get_icon_state(self, format_version: str = "2") -> list[Any]:
        self._client.calls.append("get_icon_state")
        return copy.deepcopy(self._client.icon_state)

    async def set_icon_state(self, newstate: list[Any]) -> None:
        self._client.calls.append("set_icon_state")
        self._client.written_states.append(copy.deepcopy(newstate))
        self._client.icon_state = copy.deepcopy(newstate)

    async def get_icon_pngdata(self, bundle_id: str) -> bytes:
        self._client.calls.append(f"get_icon_pngdata:{bundle_id}")
        return self._client.icons.get(bundle_id, b"")

    async def get_wallpaper_preview_image(self, wallpaper_name: str = "homescreen") -> bytes:
        self._client.calls.append("get_wallpaper_preview_image")
        return self._client.wallpaper

    async def get_installed_user_apps(self) -> dict[str, dict[str, Any]]:
        self._client.calls.append("get_installed_user_apps")
        return copy.deepcopy(self._client.installed_user_apps)


class FakeDeviceClient:
    def __init__(self, udid: str = UDID) -> None:
        self.udid = udid
        self.metrics_raw = copy.deepcopy(SAMPLE_METRICS_RAW)
        self.metrics_error: Exception | None = None
        self.icon_state: list[Any] = [
            [_app_dict("com.apple.mobilephone", "Phone")],
            [
                _app_dict("com.apple.camera", "Camera"),
                _app_dict("com.example.alpha", "Alpha"),
                _app_dict("com.example.beta", "Beta"),
                _folder_dict("Work", [_app_dict("com.example.gamma", "Gamma")]),
            ],
        ]
        self.installed_user_apps: dict[str, dict[str, Any]] = {
            "com.example.alpha": {},
            "com.example.beta": {},
            "com.example.gamma": {},
            "com.example.hidden": {},
        }
        self.icons: dict[str, bytes] = {
            "com.apple.mobilephone": _make_png((34, 197, 94)),
            "com.apple.camera": _make_png((100, 100, 100)),
            "com.example.alpha": _make_png((239, 68, 68)),
            "com.example.beta": _make_png((59, 130, 246)),
            "com.example.gamma": _make_png((249, 115, 22)),
        }
        self.wallpaper: bytes = _make_png((16, 24, 40))
        self.written_states: list[list[Any]] = []
        self.calls: list[str] = []
        self.connect_count: int = 0
        self.list_devices_calls: int = 0
        self.list_devices_error: Exception | None = None

    async def list_devices(self) -> list[FakeMuxDevice]:
        self.list_devices_calls += 1
        if self.list_devices_error is not None:
            raise self.list_devices_error
        return [FakeMuxDevice(serial=self.udid, connection_type="USB")]

    @asynccontextmanager
    async def connect(
        self,
        udid: str,
        connection_type: str | None = None,
        autopair: bool = True,
        pair_timeout: float | None = 10.0,
    ):
        self.connect_count += 1
        yield FakeSession(self, connection_type)


def _bearer(token: str = TEST_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _make_resolver_factory(
    storage: AppStorage,
    seen_storefronts: list[str] | None = None,
    genre_map: dict[str, str] | None = None,
):
    genres = genre_map or {
        "com.example.alpha": "Productivity",
        "com.example.beta": "Productivity",
        "com.example.gamma": "Finance",
    }

    def factory(storefront: str) -> CategoryResolver:
        if seen_storefronts is not None:
            seen_storefronts.append(storefront)

        async def fake_fetcher(url: str) -> dict[str, Any]:
            results = [
                {"bundleId": bid, "primaryGenreName": genre, "genres": [genre]}
                for bid, genre in genres.items()
            ]
            return {"resultCount": len(results), "results": results}

        return CategoryResolver(
            cache_path=storage.metadata_cache_path,
            overrides_path=storage.overrides_path,
            primary_storefront=storefront,
            fetcher=fake_fetcher,
        )

    return factory


@pytest.mark.asyncio
async def test_auth_rejects_missing_or_wrong_token_and_allows_query_token_on_images_only(
    aiohttp_client, tmp_path: Path
):
    storage = AppStorage(tmp_path)
    storage.save_cached_icon("U1", "com.a", "2026-11-01T10:00:00", _make_png((255, 0, 0)))
    storage.save_wallpaper("U1", _make_png((0, 0, 255)))
    fake_client = FakeDeviceClient(udid="U1")
    device_service = DeviceService(storage, client_factory=lambda: fake_client)
    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage),
    )
    client = await aiohttp_client(app)

    # JSON routes require Authorization: Bearer <token>; ?token= is forbidden.
    resp = await client.get("/api/health")
    assert resp.status == 401
    assert "error" in await resp.json()

    resp = await client.get(f"/api/health?token={TEST_TOKEN}")
    assert resp.status == 401

    resp = await client.get("/api/health", headers=_bearer("wrong"))
    assert resp.status == 401

    resp = await client.get("/api/health", headers=_bearer())
    assert resp.status == 200
    assert await resp.json() == {"ok": True}

    resp = await client.get("/api/devices")
    assert resp.status == 401

    resp = await client.get(f"/api/devices?token={TEST_TOKEN}")
    assert resp.status == 401

    resp = await client.get("/api/devices", headers=_bearer("not-the-token"))
    assert resp.status == 401

    resp = await client.get("/api/devices", headers=_bearer())
    assert resp.status == 200
    devices_payload = await resp.json()
    assert len(devices_payload["devices"]) == 1
    assert devices_payload["devices"][0]["udid"] == "U1"

    # Non-ASCII Authorization header must cleanly return 401, never 500.
    resp = await client.get("/api/devices", headers={"Authorization": "Bearer \u2603"})
    assert resp.status == 401

    # Unknown /api route without auth returns 401; with auth returns 404 JSON.
    resp = await client.get("/api/does-not-exist")
    assert resp.status == 401
    resp = await client.get("/api/does-not-exist", headers=_bearer())
    assert resp.status == 404
    assert "error" in await resp.json()

    # Icon GET allows either Bearer or single ?token=<good>.
    resp = await client.get("/api/devices/U1/icons/com.a")
    assert resp.status == 401
    resp = await client.get("/api/devices/U1/icons/com.a?token=wrong")
    assert resp.status == 401
    resp = await client.get(
        f"/api/devices/U1/icons/com.a?token={TEST_TOKEN}&token=wrong"
    )
    assert resp.status == 401
    resp = await client.get(
        f"/api/devices/U1/icons/com.a?token={TEST_TOKEN}",
        headers=_bearer("wrong"),
    )
    assert resp.status == 401

    resp = await client.get(f"/api/devices/U1/icons/com.a?token={TEST_TOKEN}")
    assert resp.status == 200
    assert resp.content_type == "image/png"
    assert (await resp.read()).startswith(b"\x89PNG")

    resp = await client.get("/api/devices/U1/icons/com.a", headers=_bearer())
    assert resp.status == 200
    assert resp.content_type == "image/png"

    resp = await client.get(f"/api/devices/U1/icons/com.missing?token={TEST_TOKEN}")
    assert resp.status == 404
    assert "error" in await resp.json()

    # Wallpaper GET allows either Bearer or ?token=<good>.
    resp = await client.get("/api/devices/U1/wallpaper")
    assert resp.status == 401
    resp = await client.get("/api/devices/U1/wallpaper?token=wrong")
    assert resp.status == 401
    resp = await client.get(f"/api/devices/U1/wallpaper?token={TEST_TOKEN}")
    assert resp.status == 200
    assert resp.content_type == "image/png"
    assert (await resp.read()).startswith(b"\x89PNG")
    resp = await client.get("/api/devices/U1/wallpaper", headers=_bearer())
    assert resp.status == 200
    assert resp.content_type == "image/png"

    resp = await client.get("/api/devices/U2/wallpaper", headers=_bearer())
    assert resp.status == 404
    assert "error" in await resp.json()


@pytest.mark.asyncio
async def test_cors_preflight_and_origin_restriction(aiohttp_client, tmp_path: Path):
    storage = AppStorage(tmp_path)
    device_service = DeviceService(storage, client_factory=FakeDeviceClient)
    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage),
    )
    client = await aiohttp_client(app)

    for origin in (
        "http://localhost:1420",
        "http://127.0.0.1:5173",
        "tauri://localhost",
        "http://tauri.localhost",
    ):
        resp = await client.options(
            "/api/devices",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization, Content-Type",
            },
        )
        assert resp.status == 204
        assert resp.headers.get("Access-Control-Allow-Origin") == origin
        assert "Authorization" in resp.headers.get("Access-Control-Allow-Headers", "")
        assert "Content-Type" in resp.headers.get("Access-Control-Allow-Headers", "")

    for bad_origin in ("https://evil.example", "http://localhost.evil.com"):
        resp = await client.options(
            "/api/devices",
            headers={"Origin": bad_origin},
        )
        assert resp.status == 204
        assert "Access-Control-Allow-Origin" not in resp.headers

    # Error responses (like 401) still carry CORS headers for allowed origins.
    resp = await client.get("/api/devices", headers={"Origin": "tauri://localhost"})
    assert resp.status == 401
    assert resp.headers.get("Access-Control-Allow-Origin") == "tauri://localhost"


@pytest.mark.asyncio
async def test_pull_enrich_tidy_preview_apply_and_backup_endpoints(
    aiohttp_client, tmp_path: Path
):
    storage = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(udid=UDID)
    device_service = DeviceService(storage, client_factory=lambda: fake_client)
    seen_storefronts: list[str] = []

    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage, seen_storefronts),
    )
    client = await aiohttp_client(app)

    # 1. Pull live device.
    resp = await client.post(f"/api/devices/{UDID}/pull", headers=_bearer())
    assert resp.status == 200
    pull = await resp.json()
    assert pull["device"]["udid"] == UDID
    assert pull["wallpaperAvailable"] is True
    assert pull["appLibraryOnlyIds"] == ["com.example.hidden"]
    layout = pull["layout"]
    assert len(layout["dock"]) == 1

    # 2. Save device prefs (storefront + widgetSlots).
    resp = await client.put(
        f"/api/devices/{UDID}/prefs",
        headers=_bearer(),
        json={"widgetSlots": {"1": 0}, "storefront": "sg"},
    )
    assert resp.status == 200
    assert await resp.json() == {"ok": True}
    assert storage.load_device_prefs(UDID) == {
        "widgetSlots": {"1": 0},
        "storefront": "sg",
    }

    # 3. Set manual overrides (category + colorBucket).
    resp = await client.put(
        "/api/overrides/com.example.beta",
        headers=_bearer(),
        json={"category": "CustomWork", "colorBucket": "Purple"},
    )
    assert resp.status == 200
    assert await resp.json() == {"ok": True}

    # Invalid colorBucket is rejected without clobbering existing override.
    resp = await client.put(
        "/api/overrides/com.example.beta",
        headers=_bearer(),
        json={"category": "ShouldNotSave", "colorBucket": "NeonRainbow"},
    )
    assert resp.status == 400
    assert "error" in await resp.json()
    saved_overrides = storage.load_overrides()
    assert saved_overrides["categories"]["com.example.beta"] == "CustomWork"
    assert saved_overrides["colors"]["com.example.beta"] == "Purple"

    # 4. Enrich items (fetches missing icons, applies category & color overrides, uses saved storefront).
    enrich_items = [
        {"id": "com.apple.camera", "bundleId": "com.apple.camera", "iconModDate": "2026-11-01T10:00:00"},
        {"id": "com.example.alpha", "bundleId": "com.example.alpha", "iconModDate": "2026-11-01T10:00:00"},
        {"id": "com.example.beta", "bundleId": "com.example.beta", "iconModDate": "2026-11-01T10:00:00"},
        {"id": "com.example.gamma", "bundleId": "com.example.gamma", "iconModDate": "2026-11-01T10:00:00"},
    ]
    resp = await client.post(
        f"/api/devices/{UDID}/enrich",
        headers=_bearer(),
        json={"items": enrich_items},
    )
    assert resp.status == 200
    metadata = (await resp.json())["metadata"]
    assert seen_storefronts == ["sg"]
    assert metadata["com.apple.camera"]["isApple"] is True
    assert metadata["com.apple.camera"]["categorySource"] == "builtin"
    assert metadata["com.apple.camera"]["colorOverridden"] is False
    assert metadata["com.example.alpha"]["category"] == "Productivity"
    assert metadata["com.example.alpha"]["categorySource"] == "itunes"
    assert metadata["com.example.alpha"]["color"]["bucket"] == "Red"
    assert metadata["com.example.alpha"]["colorOverridden"] is False
    assert metadata["com.example.alpha"]["isApple"] is False
    assert metadata["com.example.beta"]["category"] == "CustomWork"
    assert metadata["com.example.beta"]["categorySource"] == "override"
    assert metadata["com.example.beta"]["color"]["bucket"] == "Purple"
    assert metadata["com.example.beta"]["colorOverridden"] is True

    # Cached icon is now served over HTTP.
    resp = await client.get(f"/api/devices/{UDID}/icons/com.example.alpha?token={TEST_TOKEN}")
    assert resp.status == 200
    assert resp.content_type == "image/png"

    # 5. Auto-Tidy using the exact metadata shape returned by /enrich.
    resp = await client.post(
        f"/api/devices/{UDID}/tidy",
        headers=_bearer(),
        json={
            "layout": layout,
            "metadata": metadata,
            "options": {"mode": "alphabetical", "alphabeticalStyle": "flat"},
        },
    )
    assert resp.status == 200
    tidied_layout = (await resp.json())["layout"]
    page1_ids = [item["id"] for item in tidied_layout["pages"][0]["items"]]
    assert page1_ids == [
        "com.example.alpha",
        "com.example.beta",
        "com.apple.camera",
        "com.example.gamma",
    ]

    # 6. Preview apply.
    resp = await client.post(
        f"/api/devices/{UDID}/preview-apply",
        headers=_bearer(),
        json={"layout": tidied_layout},
    )
    assert resp.status == 200
    preview_apply = await resp.json()
    assert set(preview_apply.keys()) == {
        "reconciledLayout",
        "delta",
        "validation",
        "liveLayout",
        "appLibraryOnlyIds",
    }
    assert preview_apply["validation"]["ok"] is True

    # 7. Apply layout.
    resp = await client.post(
        f"/api/devices/{UDID}/apply",
        headers=_bearer(),
        json={"layout": tidied_layout},
    )
    assert resp.status == 200
    apply_result = await resp.json()
    assert apply_result["verified"] is True
    assert apply_result["timedOutWrite"] is False
    assert apply_result["backupId"].startswith("pre-apply-")

    # 8. Create manual backup and list backups.
    resp = await client.post(
        f"/api/devices/{UDID}/backups",
        headers=_bearer(),
        json={"label": "Before cleanup"},
    )
    assert resp.status == 200
    manual_backup = await resp.json()
    assert manual_backup["reason"] == "manual"
    assert manual_backup["label"] == "Before cleanup"
    manual_id = manual_backup["id"]

    resp = await client.get(f"/api/devices/{UDID}/backups", headers=_bearer())
    assert resp.status == 200
    backups = (await resp.json())["backups"]
    backup_ids = [b["id"] for b in backups]
    assert manual_id in backup_ids
    assert any(b["reason"] == "initial" for b in backups)

    # Mutate live device: uninstall gamma, install delta.
    fake_client.icon_state = [
        [_app_dict("com.apple.mobilephone", "Phone")],
        [
            _app_dict("com.apple.camera", "Camera"),
            _app_dict("com.example.alpha", "Alpha"),
            _app_dict("com.example.beta", "Beta"),
            _app_dict("com.example.delta", "Delta"),
        ],
    ]

    # 9. Preview backup against live device.
    resp = await client.get(
        f"/api/devices/{UDID}/backups/{manual_id}/preview",
        headers=_bearer(),
    )
    assert resp.status == 200
    backup_preview = await resp.json()
    assert backup_preview["missingIds"] == ["com.example.gamma"]
    assert len(backup_preview["layout"]["pages"]) == 1

    # 10. Preview restore returns same shape as preview-apply.
    resp = await client.post(
        f"/api/devices/{UDID}/backups/{manual_id}/preview-restore",
        headers=_bearer(),
        json={},
    )
    assert resp.status == 200
    restore_preview = await resp.json()
    assert set(restore_preview.keys()) == set(preview_apply.keys())
    assert restore_preview["delta"]["droppedIds"] == ["com.example.gamma"]
    assert restore_preview["delta"]["addedIds"] == ["com.example.delta"]
    assert restore_preview["validation"]["ok"] is True

    # 11. Restore backup.
    resp = await client.post(
        f"/api/devices/{UDID}/backups/{manual_id}/restore",
        headers=_bearer(),
        json={},
    )
    assert resp.status == 200
    restore_result = await resp.json()
    assert restore_result["verified"] is True
    assert restore_result["delta"]["droppedIds"] == ["com.example.gamma"]
    assert restore_result["delta"]["addedIds"] == ["com.example.delta"]


@pytest.mark.asyncio
async def test_error_responses_json_shape(aiohttp_client, tmp_path: Path):
    storage = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(udid=UDID)
    device_service = DeviceService(storage, client_factory=lambda: fake_client)
    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage),
    )
    client = await aiohttp_client(app)

    # Empty token rejected at app construction time.
    with pytest.raises(ValueError):
        create_app(storage, device_service, "")

    # Invalid JSON body -> 400.
    resp = await client.post(
        f"/api/devices/{UDID}/tidy",
        headers={**_bearer(), "Content-Type": "application/json"},
        data="{not json",
    )
    assert resp.status == 400
    assert "error" in await resp.json()

    # Invalid connectionType -> 400.
    resp = await client.post(
        f"/api/devices/{UDID}/pull",
        headers=_bearer(),
        json={"connectionType": "Bluetooth"},
    )
    assert resp.status == 400
    assert "error" in await resp.json()

    # Missing backup -> 404.
    resp = await client.get(
        f"/api/devices/{UDID}/backups/manual-does-not-exist/preview",
        headers=_bearer(),
    )
    assert resp.status == 404
    assert "error" in await resp.json()

    resp = await client.post(
        f"/api/devices/{UDID}/backups/manual-does-not-exist/preview-restore",
        headers=_bearer(),
    )
    assert resp.status == 404
    assert "error" in await resp.json()

    resp = await client.post(
        f"/api/devices/{UDID}/backups/manual-does-not-exist/restore",
        headers=_bearer(),
    )
    assert resp.status == 404
    assert "error" in await resp.json()

    # Hard validation gate failure on /apply -> 400 with validation object.
    fake_client.metrics_raw["homeScreenIconDockMaxCount"] = 1
    metrics = DeviceMetrics(
        cols=4,
        rows=6,
        max_pages=15,
        dock_max=1,
        folder_cols=3,
        folder_rows=3,
        folder_max_pages=15,
    )
    parsed, _ = parse_icon_state(fake_client.icon_state, metrics)
    bad_layout = parsed.to_dict()
    bad_layout["dock"].append(bad_layout["pages"][0]["items"].pop(0))
    resp = await client.post(
        f"/api/devices/{UDID}/apply",
        headers=_bearer(),
        json={"layout": bad_layout},
    )
    assert resp.status == 400
    err_body = await resp.json()
    assert "error" in err_body
    assert err_body["validation"]["ok"] is False

    # Unexpected exception -> 500 JSON.
    fake_client.metrics_error = RuntimeError("device exploded")
    resp = await client.post(f"/api/devices/{UDID}/pull", headers=_bearer())
    assert resp.status == 500
    assert "device exploded" in (await resp.json())["error"]


@pytest.mark.asyncio
async def test_cli_handshake_and_stdin_eof_clean_shutdown():
    bridge_dir = Path(__file__).resolve().parent.parent
    proc = subprocess.Popen(
        [sys.executable, "-m", "make_it_tidy"],
        cwd=bridge_dir,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        assert proc.stdin is not None
        line = proc.stdout.readline()
        assert line.endswith("\n"), f"Expected newline-terminated JSON handshake, got {line!r}"
        handshake = json.loads(line)
        port = handshake["port"]
        token = handshake["token"]
        assert isinstance(port, int) and port > 0
        assert isinstance(token, str) and len(token) == 64

        async with aiohttp.ClientSession() as session:
            async with session.get(f"http://127.0.0.1:{port}/api/health") as unauth_resp:
                assert unauth_resp.status == 401
            async with session.get(
                f"http://127.0.0.1:{port}/api/health",
                headers={"Authorization": f"Bearer {token}"},
            ) as auth_resp:
                assert auth_resp.status == 200
                assert await auth_resp.json() == {"ok": True}

        # Closing stdin must cleanly terminate the bridge process (no orphan).
        proc.stdin.close()
        exit_code = proc.wait(timeout=5)
        assert exit_code == 0, f"Expected clean exit 0, got {exit_code}; stderr={proc.stderr.read() if proc.stderr else ''}"
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


@pytest.mark.asyncio
async def test_manual_backup_is_lossless_and_backup_endpoints_avoid_side_effects_and_extra_pulls(
    aiohttp_client, tmp_path: Path
):
    storage = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(udid=UDID)
    raw_folder = {
        "listType": "folder",
        "displayName": "Work",
        "customFolderMeta": "preserve-me",
        "displayIdentifier": "folder-raw-id",
        "iconLists": [[_app_dict("com.example.gamma", "Gamma")], []],
    }
    fake_client.icon_state = [
        [_app_dict("com.apple.mobilephone", "Phone")],
        [_app_dict("com.example.alpha", "Alpha"), raw_folder],
        [],  # trailing empty page must be preserved verbatim in manual backup
    ]
    sentinel_wallpaper = _make_png((12, 34, 56))
    storage.save_wallpaper(UDID, sentinel_wallpaper)
    fake_client.wallpaper = _make_png((250, 10, 10))

    device_service = DeviceService(storage, client_factory=lambda: fake_client)
    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage),
    )
    client = await aiohttp_client(app)

    # 1. Manual backup saves raw SpringBoard plist verbatim with zero wallpaper/initial side effects.
    resp = await client.post(
        f"/api/devices/{UDID}/backups",
        headers=_bearer(),
        json={"label": "Lossless snapshot"},
    )
    assert resp.status == 200
    manual_meta = await resp.json()
    manual_id = manual_meta["id"]
    assert fake_client.connect_count == 1
    assert fake_client.calls == ["get_icon_state"]
    assert storage.wallpaper_path(UDID).read_bytes() == sentinel_wallpaper
    assert [b.reason for b in storage.list_backups(UDID)] == ["manual"]

    loaded_raw = storage.load_backup(UDID, manual_id)
    assert len(loaded_raw) == 3
    assert loaded_raw[2] == []
    saved_folder = loaded_raw[1][1]
    assert saved_folder["customFolderMeta"] == "preserve-me"
    assert saved_folder["displayIdentifier"] == "folder-raw-id"
    assert saved_folder["iconLists"][1] == []

    # 2. Backup preview uses exactly 1 session, no wallpaper download, no initial backup.
    fake_client.calls.clear()
    fake_client.connect_count = 0
    resp = await client.get(
        f"/api/devices/{UDID}/backups/{manual_id}/preview",
        headers=_bearer(),
    )
    assert resp.status == 200
    assert fake_client.connect_count == 1
    assert fake_client.calls.count("get_icon_state") == 1
    assert "get_wallpaper_preview_image" not in fake_client.calls
    assert storage.wallpaper_path(UDID).read_bytes() == sentinel_wallpaper
    assert [b.reason for b in storage.list_backups(UDID)] == ["manual"]

    # 3. Backup preview-restore uses exactly 1 session, no wallpaper download, no initial backup.
    fake_client.calls.clear()
    fake_client.connect_count = 0
    resp = await client.post(
        f"/api/devices/{UDID}/backups/{manual_id}/preview-restore",
        headers=_bearer(),
        json={},
    )
    assert resp.status == 200
    preview_restore = await resp.json()
    assert preview_restore["validation"]["ok"] is True
    assert fake_client.connect_count == 1
    assert fake_client.calls.count("get_homescreen_icon_metrics") == 1
    assert fake_client.calls.count("get_icon_state") == 1
    assert fake_client.calls.count("get_installed_user_apps") == 1
    assert "get_wallpaper_preview_image" not in fake_client.calls
    assert storage.wallpaper_path(UDID).read_bytes() == sentinel_wallpaper
    assert [b.reason for b in storage.list_backups(UDID)] == ["manual"]

    # 4. Backup restore uses 1 write session + 1 readback verification session (no redundant pull session).
    fake_client.calls.clear()
    fake_client.connect_count = 0
    resp = await client.post(
        f"/api/devices/{UDID}/backups/{manual_id}/restore",
        headers=_bearer(),
        json={},
    )
    assert resp.status == 200
    assert (await resp.json())["verified"] is True
    assert fake_client.connect_count == 2
    assert fake_client.calls.count("set_icon_state") == 1
    assert "get_wallpaper_preview_image" not in fake_client.calls
    assert storage.wallpaper_path(UDID).read_bytes() == sentinel_wallpaper


@pytest.mark.asyncio
async def test_endpoints_canonicalize_hyphenless_and_lowercased_udid(
    aiohttp_client, tmp_path: Path
):
    canonical_udid = "00008110-ABCD0001"
    alias_udid = "00008110abcd0001"
    storage = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(udid=canonical_udid)
    device_service = DeviceService(storage, client_factory=lambda: fake_client)
    seen_storefronts: list[str] = []

    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage, seen_storefronts),
    )
    client = await aiohttp_client(app)

    # Save prefs using alias UDID -> stored under canonical UDID.
    resp = await client.put(
        f"/api/devices/{alias_udid}/prefs",
        headers=_bearer(),
        json={"widgetSlots": {"1": 0}, "storefront": "jp"},
    )
    assert resp.status == 200
    assert storage.load_device_prefs(canonical_udid) == {
        "widgetSlots": {"1": 0},
        "storefront": "jp",
    }
    assert alias_udid not in storage.load_overrides()["devices"]

    # Enrich using alias UDID -> picks up canonical storefront pref and cached icon color.
    resp = await client.post(
        f"/api/devices/{alias_udid}/enrich",
        headers=_bearer(),
        json={
            "items": [
                {
                    "id": "com.example.alpha",
                    "bundleId": "com.example.alpha",
                    "iconModDate": "2026-11-01T10:00:00",
                }
            ]
        },
    )
    assert resp.status == 200
    meta = (await resp.json())["metadata"]["com.example.alpha"]
    assert seen_storefronts == ["jp"]
    assert meta["color"]["bucket"] == "Red"

    # Icon GET via alias UDID serves canonical cached PNG.
    resp = await client.get(
        f"/api/devices/{alias_udid}/icons/com.example.alpha?token={TEST_TOKEN}"
    )
    assert resp.status == 200
    assert resp.content_type == "image/png"

    # Manual backup, list, preview, preview-restore, and restore via alias UDID all use canonical storage dir.
    resp = await client.post(
        f"/api/devices/{alias_udid}/backups",
        headers=_bearer(),
        json={"label": "Alias backup"},
    )
    assert resp.status == 200
    backup_meta = await resp.json()
    assert backup_meta["udid"] == canonical_udid
    backup_id = backup_meta["id"]

    resp = await client.get(f"/api/devices/{alias_udid}/backups", headers=_bearer())
    assert resp.status == 200
    assert [b["id"] for b in (await resp.json())["backups"]] == [backup_id]

    resp = await client.get(
        f"/api/devices/{alias_udid}/backups/{backup_id}/preview",
        headers=_bearer(),
    )
    assert resp.status == 200

    resp = await client.post(
        f"/api/devices/{alias_udid}/backups/{backup_id}/preview-restore",
        headers=_bearer(),
    )
    assert resp.status == 200

    resp = await client.post(
        f"/api/devices/{alias_udid}/backups/{backup_id}/restore",
        headers=_bearer(),
    )
    assert resp.status == 200
    assert (await resp.json())["verified"] is True

    # No alias directories created under backups/ or cache/.
    assert [p.name for p in storage.backups_dir.iterdir()] == [canonical_udid]
    assert [p.name for p in storage.cache_dir.iterdir()] == [canonical_udid]


@pytest.mark.asyncio
async def test_cached_assets_and_backups_avoid_usbmux_and_survive_usbmux_errors(
    aiohttp_client, tmp_path: Path
):
    canonical_udid = "00008110-CACHE001"
    alias_udid = "00008110cache001"
    storage = AppStorage(tmp_path)
    storage.save_cached_icon(
        canonical_udid, "com.example.alpha", "2026-11-01T10:00:00", _make_png((239, 68, 68))
    )
    fake_client = FakeDeviceClient(udid=canonical_udid)
    device_service = DeviceService(storage, client_factory=lambda: fake_client)
    app = create_app(
        storage,
        device_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage),
    )
    client = await aiohttp_client(app)

    # Initial pull populates the canonical UDID cache, wallpaper, and initial backup.
    resp = await client.post(f"/api/devices/{canonical_udid}/pull", headers=_bearer())
    assert resp.status == 200
    assert fake_client.list_devices_calls >= 1

    # Repeated icon/wallpaper/backups GETs hit usbmux.list_devices() zero additional times.
    fake_client.list_devices_calls = 0
    for _ in range(5):
        resp = await client.get(
            f"/api/devices/{alias_udid}/icons/com.example.alpha?token={TEST_TOKEN}"
        )
        assert resp.status == 200
        resp = await client.get(f"/api/devices/{alias_udid}/wallpaper?token={TEST_TOKEN}")
        assert resp.status == 200
        resp = await client.get(f"/api/devices/{alias_udid}/backups", headers=_bearer())
        assert resp.status == 200
    assert fake_client.list_devices_calls == 0

    # Even if usbmuxd throws errors after unplug/hiccup, cached assets still return 200.
    fake_client.list_devices_error = RuntimeError("usbmuxd down")
    resp = await client.get(
        f"/api/devices/{canonical_udid}/icons/com.example.alpha?token={TEST_TOKEN}"
    )
    assert resp.status == 200
    resp = await client.get(f"/api/devices/{canonical_udid}/wallpaper?token={TEST_TOKEN}")
    assert resp.status == 200
    resp = await client.get(f"/api/devices/{canonical_udid}/backups", headers=_bearer())
    assert resp.status == 200
    assert fake_client.list_devices_calls == 0

    # Fresh DeviceService (cold cache) also survives usbmuxd error by matching disk dirs.
    cold_client = FakeDeviceClient(udid=canonical_udid)
    cold_client.list_devices_error = RuntimeError("usbmuxd down")
    cold_service = DeviceService(storage, client_factory=lambda: cold_client)
    cold_app = create_app(
        storage,
        cold_service,
        TEST_TOKEN,
        category_resolver_factory=_make_resolver_factory(storage),
    )
    cold_http = await aiohttp_client(cold_app)
    resp = await cold_http.get(
        f"/api/devices/{alias_udid}/icons/com.example.alpha?token={TEST_TOKEN}"
    )
    assert resp.status == 200
    resp = await cold_http.get(f"/api/devices/{alias_udid}/wallpaper?token={TEST_TOKEN}")
    assert resp.status == 200
    resp = await cold_http.get(f"/api/devices/{alias_udid}/backups", headers=_bearer())
    assert resp.status == 200
    assert cold_client.list_devices_calls == 1

    # PUT prefs merges widgetSlots keys so setting "1": 0 preserves "2": 4.
    resp = await cold_http.put(
        f"/api/devices/{canonical_udid}/prefs",
        headers=_bearer(),
        json={"widgetSlots": {"1": 8, "2": 4}},
    )
    assert resp.status == 200
    resp = await cold_http.put(
        f"/api/devices/{canonical_udid}/prefs",
        headers=_bearer(),
        json={"widgetSlots": {"1": 0}},
    )
    assert resp.status == 200
    assert storage.load_device_prefs(canonical_udid)["widgetSlots"] == {"1": 0, "2": 4}

