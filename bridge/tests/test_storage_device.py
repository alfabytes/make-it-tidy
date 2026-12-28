from __future__ import annotations

import asyncio
import copy
import json
import plistlib
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from make_it_tidy.device import (
    ApplyResult,
    DeviceService,
    DeviceSummary,
    LayoutValidationError,
    PreviewApplyResult,
    PullResult,
)
from make_it_tidy.models import (
    AppItem,
    DeviceMetrics,
    FolderItem,
    LayoutModel,
    PageModel,
    parse_icon_state,
)
from make_it_tidy.storage import AppStorage, BackupMeta

SAMPLE_METRICS_RAW: dict[str, int] = {
    "homeScreenIconColumns": 4,
    "homeScreenIconRows": 6,
    "homeScreenIconMaxPages": 15,
    "homeScreenIconDockMaxCount": 4,
    "homeScreenIconFolderColumns": 3,
    "homeScreenIconFolderRows": 3,
    "homeScreenIconFolderMaxPages": 15,
}

SAMPLE_METRICS = DeviceMetrics(
    cols=4,
    rows=6,
    max_pages=15,
    dock_max=4,
    folder_cols=3,
    folder_rows=3,
    folder_max_pages=15,
)


def _app(
    bundle_id: str,
    display_name: str | None = None,
    *,
    mod_date: datetime | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {
        "bundleIdentifier": bundle_id,
        "displayIdentifier": bundle_id,
        "displayName": display_name or bundle_id.split(".")[-1].title(),
        "bundleVersion": "1.2.3",
        "iconModDate": mod_date or datetime(2026, 11, 1, 12, 0),
    }
    if extra:
        item.update(extra)
    return item


def _folder(name: str, apps: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "listType": "folder",
        "displayName": name,
        "iconLists": [apps[i : i + 9] for i in range(0, len(apps), 9)],
    }


SAMPLE_RAW: list[Any] = [
    [_app("com.apple.mobilephone", "Phone"), _app("com.apple.MobileSMS", "Messages")],
    [
        _app(
            "com.example.alpha",
            "Alpha",
            extra={"appleUnknownKey": "preserve-me", "blob": b"\x01\x02"},
        ),
        _folder("Work", [_app("com.example.beta", "Beta"), _app("com.example.gamma", "Gamma")]),
    ],
]


@dataclass
class FakeMuxDevice:
    devid: int
    serial: str
    connection_type: str


class FakeSession:
    def __init__(self, client: FakeDeviceClient, conn_type: str | None) -> None:
        self._client = client
        self.connection_type = conn_type
        self.device_info = {
            "DeviceName": client.device_name,
            "ProductType": client.product_type,
            "ProductVersion": client.product_version,
            "UniqueDeviceID": client.udid,
        }
        self.calls: list[str] = []

    async def get_homescreen_icon_metrics(self) -> dict[str, int]:
        self.calls.append("get_homescreen_icon_metrics")
        return copy.deepcopy(self._client.metrics_raw)

    async def get_icon_state(self, format_version: str = "2") -> list[Any]:
        self.calls.append(f"get_icon_state:{format_version}")
        return copy.deepcopy(self._client.icon_state)

    async def set_icon_state(self, newstate: list[Any]) -> None:
        self.calls.append("set_icon_state")
        self._client.written_states.append(copy.deepcopy(newstate))
        if self._client.on_set_icon_state is not None:
            await self._client.on_set_icon_state(self._client, newstate)
            return
        if not self._client.ignore_writes:
            self._client.icon_state = copy.deepcopy(newstate)

    async def get_icon_pngdata(self, bundle_id: str) -> bytes:
        self.calls.append(f"get_icon_pngdata:{bundle_id}")
        if bundle_id in self._client.icon_errors:
            raise RuntimeError(f"icon failed for {bundle_id}")
        return self._client.icons[bundle_id]

    async def get_wallpaper_preview_image(self, wallpaper_name: str = "homescreen") -> bytes:
        self.calls.append(f"get_wallpaper_preview_image:{wallpaper_name}")
        if self._client.wallpaper_error is not None:
            raise self._client.wallpaper_error
        return self._client.wallpaper_bytes

    async def get_installed_user_apps(self) -> dict[str, dict[str, Any]]:
        self.calls.append("get_installed_user_apps")
        return copy.deepcopy(self._client.installed_user_apps)


class FakeDeviceClient:
    def __init__(
        self,
        *,
        udid: str = "UDID1",
        mux_devices: list[FakeMuxDevice] | None = None,
        icon_state: list[Any] | None = None,
        metrics_raw: dict[str, int] | None = None,
        installed_user_apps: dict[str, dict[str, Any]] | None = None,
        icons: dict[str, bytes] | None = None,
        icon_errors: set[str] | None = None,
        wallpaper_bytes: bytes = b"fake-wallpaper-png",
        wallpaper_error: Exception | None = None,
        device_name: str = "iPhone 13 Pro",
        product_type: str = "iPhone14,2",
        product_version: str = "27.2.1",
        ignore_writes: bool = False,
        on_set_icon_state: Any = None,
    ) -> None:
        self.udid = udid
        self.mux_devices = (
            mux_devices
            if mux_devices is not None
            else [FakeMuxDevice(devid=1, serial=udid, connection_type="USB")]
        )
        self.icon_state = copy.deepcopy(icon_state if icon_state is not None else SAMPLE_RAW)
        self.metrics_raw = copy.deepcopy(
            metrics_raw if metrics_raw is not None else SAMPLE_METRICS_RAW
        )
        self.installed_user_apps = copy.deepcopy(
            installed_user_apps if installed_user_apps is not None else {}
        )
        self.icons = dict(icons or {})
        self.icon_errors = set(icon_errors or set())
        self.wallpaper_bytes = wallpaper_bytes
        self.wallpaper_error = wallpaper_error
        self.device_name = device_name
        self.product_type = product_type
        self.product_version = product_version
        self.ignore_writes = ignore_writes
        self.on_set_icon_state = on_set_icon_state

        self.sessions: list[FakeSession] = []
        self.connect_args: list[tuple[str, str | None]] = []
        self.connect_kwargs: list[dict[str, Any]] = []
        self.closed_sessions: int = 0
        self.written_states: list[list[Any]] = []
        self.connect_error: Exception | None = None
        self.connect_delay_s: float = 0.0

    async def list_devices(self) -> list[FakeMuxDevice]:
        return list(self.mux_devices)

    @asynccontextmanager
    async def connect(
        self,
        udid: str,
        connection_type: str | None = None,
        autopair: bool = True,
        pair_timeout: float | None = 10.0,
    ):
        self.connect_args.append((udid, connection_type))
        self.connect_kwargs.append(
            {"autopair": autopair, "pair_timeout": pair_timeout}
        )
        if self.connect_delay_s > 0:
            await asyncio.sleep(self.connect_delay_s)
        if self.connect_error is not None:
            raise self.connect_error
        session = FakeSession(self, connection_type)
        self.sessions.append(session)
        try:
            yield session
        finally:
            self.closed_sessions += 1


def test_backup_retention_never_deletes_initial_and_caps_at_50(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    init = store.ensure_initial_backup("UDID1", SAMPLE_RAW)
    assert init is not None
    assert store.ensure_initial_backup("UDID1", SAMPLE_RAW) is None  # idempotent
    for i in range(60):
        store.save_backup("UDID1", SAMPLE_RAW, reason="pre-apply", label=f"run-{i}")
    backups = store.list_backups("UDID1")
    assert len(backups) == 50
    assert any(b.id == init.id and b.reason == "initial" for b in backups)
    labels = {b.label for b in backups if b.reason == "pre-apply"}
    assert "run-59" in labels
    assert "run-11" in labels
    assert "run-0" not in labels
    assert "run-10" not in labels
    # Verify stale .plist and .meta.json files were physically removed.
    plist_files = list((tmp_path / "backups" / "UDID1").glob("*.plist"))
    meta_files = list((tmp_path / "backups" / "UDID1").glob("*.meta.json"))
    assert len(plist_files) == 50
    assert len(meta_files) == 50


def test_backup_lossless_binary_plist_round_trip_and_meta(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    meta = store.save_backup("UDID1", SAMPLE_RAW, reason="manual", label="Before tweak")
    assert isinstance(meta, BackupMeta)
    assert meta.page_count == 1
    assert meta.folder_count == 1
    assert meta.app_count == 5

    plist_path = tmp_path / "backups" / "UDID1" / f"{meta.id}.plist"
    raw_bytes = plist_path.read_bytes()
    assert raw_bytes.startswith(b"bplist00")
    assert plistlib.loads(raw_bytes) == SAMPLE_RAW

    loaded = store.load_backup("UDID1", meta.id)
    assert loaded == SAMPLE_RAW
    assert loaded[1][0]["appleUnknownKey"] == "preserve-me"
    assert loaded[1][0]["blob"] == b"\x01\x02"
    assert isinstance(loaded[1][0]["iconModDate"], datetime)

    wire = meta.to_dict()
    assert set(wire.keys()) == {
        "id",
        "udid",
        "createdAt",
        "reason",
        "label",
        "pageCount",
        "folderCount",
        "appCount",
    }
    json.dumps(wire)

    with pytest.raises(FileNotFoundError):
        store.load_backup("UDID1", "missing-backup-id")
    with pytest.raises(ValueError):
        store.load_backup("../escape", meta.id)
    with pytest.raises(ValueError):
        store.load_backup("UDID1", "../escape")

    # Timezone-aware datetimes are normalized to naive UTC rather than failing plistlib.dumps.
    aware_raw = [[_app("com.example.tz", "TZ", mod_date=datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc))]]
    tz_meta = store.save_backup("UDID1", aware_raw, reason="manual", label="tz-test")
    assert store.load_backup("UDID1", tz_meta.id)[0][0]["iconModDate"] == datetime(2026, 11, 1, 12, 0)


def test_icon_cache_invalidates_when_icon_mod_date_changes(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    store.save_cached_icon("UDID1", "com.a", "2026-11-01", b"old-png")
    assert store.get_cached_icon("UDID1", "com.a", "2026-11-01") == b"old-png"
    assert store.get_cached_icon("UDID1", "com.a", "2026-12-01") is None
    assert store.get_cached_icon("UDID1", "com.a", None) is None

    # Special chars and case sensitivity do not collide or escape cache directory.
    p1 = store.save_cached_icon("UDID1", "com.App/Special:1", None, b"one")
    p2 = store.save_cached_icon("UDID1", "com.app/special:1", None, b"two")
    assert p1 != p2
    assert p1.parent == tmp_path / "cache" / "UDID1" / "icons"
    assert store.get_cached_icon("UDID1", "com.App/Special:1", None) == b"one"
    assert store.get_cached_icon("UDID1", "com.app/special:1", None) == b"two"

    index_data = json.loads(
        (tmp_path / "cache" / "UDID1" / "icons" / "icon_index.json").read_text(encoding="utf-8")
    )
    assert index_data["com.a"] == "2026-11-01"
    assert index_data["com.App/Special:1"] is None


def test_wallpaper_and_overrides_preserve_unrelated_keys(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    wp = store.save_wallpaper("UDID1", b"wall-bytes")
    assert wp == store.wallpaper_path("UDID1")
    assert wp.read_bytes() == b"wall-bytes"

    overrides_path = tmp_path / "overrides.json"
    overrides_path.write_text(
        json.dumps(
            {
                "categories": {"com.a": "Productivity"},
                "customKey": {"keep": True},
            }
        ),
        encoding="utf-8",
    )

    store.set_color_override("com.a", "Blue")
    store.save_device_prefs(
        "UDID1",
        {"widgetSlots": {1: 8, "3": 4}, "storefront": "id"},
    )
    doc = store.load_overrides()
    assert doc["categories"] == {"com.a": "Productivity"}
    assert doc["colors"] == {"com.a": "Blue"}
    assert doc["devices"]["UDID1"] == {"widgetSlots": {"1": 8, "3": 4}, "storefront": "id"}
    assert doc["customKey"] == {"keep": True}

    store.set_color_override("com.a", None)
    doc_after = store.load_overrides()
    assert doc_after["colors"] == {}
    assert doc_after["categories"] == {"com.a": "Productivity"}
    assert doc_after["customKey"] == {"keep": True}
    assert store.load_device_prefs("UDID1") == {
        "widgetSlots": {"1": 8, "3": 4},
        "storefront": "id",
    }
    assert store.load_device_prefs("UNKNOWN") == {}


@pytest.mark.asyncio
async def test_list_devices_prefers_usb_when_both_usb_and_network_present(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(
        udid="00008110-001234",
        mux_devices=[
            FakeMuxDevice(devid=1, serial="00008110-001234", connection_type="Network"),
            FakeMuxDevice(devid=2, serial="00008110-001234", connection_type="USB"),
        ],
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    devices = await service.list_devices()
    assert len(devices) == 1
    dev = devices[0]
    assert isinstance(dev, DeviceSummary)
    assert dev.udid == "00008110-001234"
    assert dev.connection_type == "USB"
    assert dev.available_connections == ["USB", "Network"]
    assert fake_client.connect_args == [("00008110-001234", "USB")]
    assert dev.to_dict() == {
        "udid": "00008110-001234",
        "name": "iPhone 13 Pro",
        "productType": "iPhone14,2",
        "productVersion": "27.2.1",
        "connectionType": "USB",
        "availableConnections": ["USB", "Network"],
    }


@pytest.mark.asyncio
async def test_pull_device_applies_widget_prefs_app_library_and_wallpaper_fallback(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    # Page 1 already heuristically has widgets (1 app out of 6 slots in 3x2 custom metrics).
    # Save prefs: Page 1 explicitly cleared to 0 widgets; Page 2 newly reserved 2 widgets.
    store.save_device_prefs("UDID1", {"widgetSlots": {1: 0, 2: 2}, "storefront": "id"})

    custom_metrics_raw = {
        "homeScreenIconColumns": 3,
        "homeScreenIconRows": 2,
        "homeScreenIconMaxPages": 10,
        "homeScreenIconDockMaxCount": 3,
        "homeScreenIconFolderColumns": 2,
        "homeScreenIconFolderRows": 2,
        "homeScreenIconFolderMaxPages": 5,
    }
    raw_state = [
        [_app("com.apple.mobilephone", "Phone")],
        [_app("com.example.p1", "P1")],
        [_app("com.example.p2", "P2")],
    ]
    fake_client = FakeDeviceClient(
        icon_state=raw_state,
        metrics_raw=custom_metrics_raw,
        installed_user_apps={
            "com.example.p1": {},
            "com.example.p2": {},
            "com.example.hidden": {},
        },
        wallpaper_error=RuntimeError("poster wallpaper unsupported"),
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    result = await service.pull_device("UDID1")
    assert isinstance(result, PullResult)
    assert result.wallpaper_available is False
    assert result.app_library_only_ids == ["com.example.hidden"]
    assert result.layout.metrics.cols == 3
    assert result.layout.metrics.rows == 2
    assert result.layout.metrics.dock_max == 3

    page1, page2 = result.layout.pages
    assert page1.reserved_widget_slots == 0
    assert page1.original_widget_page_index is None
    assert page1.locked is False
    assert page2.reserved_widget_slots == 2
    assert page2.original_widget_page_index == 2
    assert page2.locked is True

    # Initial backup saved automatically once.
    backups = store.list_backups("UDID1")
    assert len(backups) == 1
    assert backups[0].reason == "initial"
    assert store.load_backup("UDID1", backups[0].id) == raw_state

    wire = result.to_dict()
    assert set(wire.keys()) == {"device", "layout", "appLibraryOnlyIds", "wallpaperAvailable"}
    json.dumps(wire)


@pytest.mark.asyncio
async def test_fetch_missing_icons_uses_cache_skips_webclips_and_tolerates_errors(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    store.save_cached_icon("UDID1", "com.cached", "2026-11-01", b"cached-bytes")

    items = [
        AppItem("com.cached", "com.cached", "Cached", False, "2026-11-01", "com.cached"),
        AppItem("com.fresh", "com.fresh", "Fresh", False, "2026-11-02", "com.fresh"),
        AppItem("com.broken", "com.broken", "Broken", False, "2026-11-02", "com.broken"),
        AppItem("webclip-1", None, "Web", True, None, "webclip-1"),
    ]
    fake_client = FakeDeviceClient(
        icons={"com.fresh": b"fresh-png"},
        icon_errors={"com.broken"},
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    res = await service.fetch_missing_icons("UDID1", items)
    assert res == {
        "com.cached": True,
        "com.fresh": True,
        "com.broken": False,
        "webclip-1": False,
    }
    assert store.get_cached_icon("UDID1", "com.fresh", "2026-11-02") == b"fresh-png"
    assert fake_client.sessions[0].calls == [
        "get_icon_pngdata:com.fresh",
        "get_icon_pngdata:com.broken",
    ]

    # When everything is cached, no device connection is opened.
    cached_only_client = FakeDeviceClient()
    cached_service = DeviceService(store, client_factory=lambda: cached_only_client)
    res2 = await cached_service.fetch_missing_icons("UDID1", items[:2])
    assert res2 == {"com.cached": True, "com.fresh": True}
    assert cached_only_client.connect_args == []


@pytest.mark.asyncio
async def test_fetch_missing_icons_and_pull_use_canonical_serial_for_storage(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    canonical = "00008110-001234ABCD"
    non_canonical = "00008110001234abcd"
    fake_client = FakeDeviceClient(
        udid="DIFFERENT-LOCKDOWN-ID",
        mux_devices=[FakeMuxDevice(devid=1, serial=canonical, connection_type="USB")],
        icons={"com.canonical": b"canonical-png"},
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    pull_res = await service.pull_device(non_canonical)
    assert pull_res.device.udid == canonical
    assert store.wallpaper_path(canonical).exists()
    assert not (tmp_path / "cache" / non_canonical).exists()
    assert not (tmp_path / "cache" / "DIFFERENT-LOCKDOWN-ID").exists()
    assert len(store.list_backups(canonical)) == 1

    items = [AppItem("com.canonical", "com.canonical", "Canonical", False, "2026-11-01", "com.canonical")]
    fetched = await service.fetch_missing_icons(non_canonical, items)
    assert fetched == {"com.canonical": True}
    assert store.get_cached_icon(canonical, "com.canonical", "2026-11-01") == b"canonical-png"
    assert not (tmp_path / "cache" / non_canonical).exists()

    # Subsequent call with non-canonical UDID hits canonical cache without connecting.
    cache_check_client = FakeDeviceClient(
        mux_devices=[FakeMuxDevice(devid=1, serial=canonical, connection_type="USB")],
    )
    cache_service = DeviceService(store, client_factory=lambda: cache_check_client)
    assert await cache_service.fetch_missing_icons(non_canonical, items) == {"com.canonical": True}
    assert cache_check_client.connect_args == []


@pytest.mark.asyncio
async def test_connection_type_validation_and_no_fabricated_available_connections(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(
        udid="UDID1",
        mux_devices=[FakeMuxDevice(devid=1, serial="UDID1", connection_type="USB")],
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    for bad_conn in ("usb", "foo", ""):
        with pytest.raises(ValueError, match="Invalid connection_type"):
            await service.pull_device("UDID1", connection_type=bad_conn)
        with pytest.raises(ValueError, match="Invalid connection_type"):
            await service.fetch_missing_icons("UDID1", [], connection_type=bad_conn)

    # Explicit Network request does not fabricate "Network" into availableConnections.
    pull_res = await service.pull_device("UDID1", connection_type="Network")
    assert pull_res.device.connection_type == "Network"
    assert pull_res.device.available_connections == ["USB"]

    # Absent from usbmux.list_devices() -> availableConnections is empty, never fabricated.
    absent_client = FakeDeviceClient(udid="UDID1", mux_devices=[])
    absent_service = DeviceService(store, client_factory=lambda: absent_client)
    absent_res = await absent_service.pull_device("UDID1")
    assert absent_res.device.available_connections == []


@pytest.mark.asyncio
async def test_preview_apply_reconciles_and_validates_without_writing_or_backing_up(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    live_raw = [
        [_app("com.apple.mobilephone", "Phone")],
        [_app("com.example.keep", "Keep"), _app("com.example.new", "New")],
    ]
    fake_client = FakeDeviceClient(
        icon_state=live_raw,
        installed_user_apps={
            "com.example.keep": {},
            "com.example.new": {},
            "com.example.libonly": {},
        },
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    target_raw = [
        [_app("com.apple.mobilephone", "Phone")],
        [_app("com.example.keep", "Keep"), _app("com.example.removed", "Removed")],
    ]
    target_layout, _ = parse_icon_state(target_raw, SAMPLE_METRICS)

    preview = await service.preview_apply("UDID1", target_layout)
    assert isinstance(preview, PreviewApplyResult)
    assert preview.delta.dropped_ids == ["com.example.removed"]
    assert preview.delta.added_ids == ["com.example.new"]
    assert preview.validation.ok is True
    assert preview.app_library_only_ids == ["com.example.libonly"]
    assert any("App Library" in w for w in preview.validation.warnings)
    assert fake_client.written_states == []
    assert store.list_backups("UDID1") == []

    wire = preview.to_dict()
    assert set(wire.keys()) == {
        "reconciledLayout",
        "delta",
        "validation",
        "liveLayout",
        "appLibraryOnlyIds",
    }
    json.dumps(wire)


@pytest.mark.asyncio
async def test_apply_aborts_before_backup_or_write_when_validation_fails(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(icon_state=SAMPLE_RAW)
    service = DeviceService(store, client_factory=lambda: fake_client)

    # Violate dockMax=4 with 5 items (using valid live apps + extra mock? No, easiest:
    # widget-bearing page missing originalWidgetPageIndex).
    invalid_layout = LayoutModel(
        metrics=SAMPLE_METRICS,
        dock=[AppItem("com.apple.mobilephone", "com.apple.mobilephone", "Phone", False, None, "com.apple.mobilephone")],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[AppItem("com.example.alpha", "com.example.alpha", "Alpha", False, None, "com.example.alpha")],
                reserved_widget_slots=5,
                locked=True,
                original_widget_page_index=None,
            )
        ],
    )

    with pytest.raises(LayoutValidationError) as exc_info:
        await service.apply_layout("UDID1", invalid_layout, verify_delay_s=0.0)

    assert exc_info.value.validation.ok is False
    assert fake_client.written_states == []
    assert store.list_backups("UDID1") == []


@pytest.mark.asyncio
async def test_apply_handles_write_timeout_via_fresh_readback_verification(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)

    async def timeout_after_mutating(client: FakeDeviceClient, newstate: list[Any]) -> None:
        client.icon_state = copy.deepcopy(newstate)
        raise asyncio.TimeoutError("reply stalled")

    fake_client = FakeDeviceClient(
        icon_state=SAMPLE_RAW,
        on_set_icon_state=timeout_after_mutating,
    )
    service = DeviceService(store, client_factory=lambda: fake_client)

    target_layout, _ = parse_icon_state(
        [
            [_app("com.apple.mobilephone", "Phone"), _app("com.apple.MobileSMS", "Messages")],
            [
                _folder(
                    "Organized",
                    [
                        _app("com.example.alpha", "Alpha"),
                        _app("com.example.beta", "Beta"),
                        _app("com.example.gamma", "Gamma"),
                    ],
                )
            ],
        ],
        SAMPLE_METRICS,
    )

    result = await service.apply_layout(
        "UDID1",
        target_layout,
        write_timeout_s=0.5,
        verify_delay_s=0.01,
    )
    assert isinstance(result, ApplyResult)
    assert result.verified is True
    assert result.timed_out_write is True
    assert result.mismatch_reason is None

    # Pre-apply backup captured the original LIVE raw state before mutating.
    backup_raw = store.load_backup("UDID1", result.backup_id)
    assert backup_raw == SAMPLE_RAW
    backups = store.list_backups("UDID1")
    assert len(backups) == 1
    assert backups[0].reason == "pre-apply"

    # Unknown live dict keys were preserved verbatim in the serialized payload.
    written_folder_apps = fake_client.written_states[0][1][0]["iconLists"][0]
    assert written_folder_apps[0]["appleUnknownKey"] == "preserve-me"
    assert written_folder_apps[0]["blob"] == b"\x01\x02"

    # Fresh second connection was opened for readback verification after closing the first.
    assert len(fake_client.sessions) == 2
    assert fake_client.closed_sessions == 2
    assert fake_client.sessions[1] is not fake_client.sessions[0]
    assert "set_icon_state" not in fake_client.sessions[1].calls

    wire = result.to_dict()
    assert set(wire.keys()) == {
        "verified",
        "timedOutWrite",
        "backupId",
        "delta",
        "readbackLayout",
        "mismatchReason",
    }
    json.dumps(wire)


@pytest.mark.asyncio
async def test_apply_detects_readback_mismatch_and_exposes_backup_id(tmp_path: Path) -> None:
    store = AppStorage(tmp_path)
    fake_client = FakeDeviceClient(icon_state=SAMPLE_RAW, ignore_writes=True)
    service = DeviceService(store, client_factory=lambda: fake_client)

    target_layout, _ = parse_icon_state(
        [
            [_app("com.apple.mobilephone", "Phone"), _app("com.apple.MobileSMS", "Messages")],
            [
                _app("com.example.alpha", "Alpha"),
                _app("com.example.beta", "Beta"),
                _app("com.example.gamma", "Gamma"),
            ],
        ],
        SAMPLE_METRICS,
    )

    result = await service.apply_layout(
        "UDID1",
        target_layout,
        write_timeout_s=1.0,
        verify_delay_s=0.01,
    )
    assert result.verified is False
    assert result.timed_out_write is False
    assert result.backup_id
    assert result.mismatch_reason is not None
    assert "mismatch" in result.mismatch_reason.lower()
    assert store.load_backup("UDID1", result.backup_id) == SAMPLE_RAW
    assert isinstance(result.readback_layout.pages[0].items[1], FolderItem)


@pytest.mark.asyncio
async def test_list_devices_disables_autopair_and_recovers_from_locked_or_slow_device(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)

    # Raising probe (e.g. untrusted/locked device) returns fallback summary immediately.
    err_client = FakeDeviceClient(udid="LOCKED-1")
    err_client.connect_error = RuntimeError("User denied trust")
    service_err = DeviceService(store, client_factory=lambda: err_client, probe_timeout_s=0.1)

    devices = await service_err.list_devices()
    assert len(devices) == 1
    assert devices[0].udid == "LOCKED-1"
    assert devices[0].name == "Locked iPhone"
    assert devices[0].product_type == ""
    assert devices[0].product_version == ""
    assert err_client.connect_kwargs == [{"autopair": False, "pair_timeout": 0.0}]

    # Hanging probe times out cleanly instead of blocking discovery.
    slow_client = FakeDeviceClient(udid="SLOW-1")
    slow_client.connect_delay_s = 1.0
    service_slow = DeviceService(store, client_factory=lambda: slow_client, probe_timeout_s=0.05)

    slow_devices = await service_slow.list_devices()
    assert len(slow_devices) == 1
    assert slow_devices[0].udid == "SLOW-1"
    assert slow_devices[0].name == "Locked iPhone"
    assert slow_client.connect_kwargs == [{"autopair": False, "pair_timeout": 0.0}]


def test_save_device_prefs_merges_widget_slots_and_preserves_explicit_zero(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    store.save_device_prefs("UDID1", {"widgetSlots": {"1": 8, "2": 4}, "storefront": "sg"})
    store.save_device_prefs("UDID1", {"widgetSlots": {"1": 0}, "storefront": "sg"})
    assert store.load_device_prefs("UDID1") == {
        "widgetSlots": {"1": 0, "2": 4},
        "storefront": "sg",
    }


@pytest.mark.asyncio
async def test_backup_preview_preview_restore_and_restore_apply_saved_widget_slot_prefs(
    tmp_path: Path,
) -> None:
    store = AppStorage(tmp_path)
    # 4x6 grid (24 slots). Backup has 16 apps on the final page (Page 1),
    # and saved prefs reserve 8 widget slots on Page 1 (capacity = 16).
    backup_raw = [
        [_app("com.apple.mobilephone", "Phone")],
        [_app(f"com.example.a{i}", f"A{i}") for i in range(16)],
    ]
    backup = store.save_backup("UDID1", backup_raw, reason="manual", label="Widget Page 1")
    store.save_device_prefs("UDID1", {"widgetSlots": {"1": 8}})

    # Live phone has an extra newly installed app.
    live_raw = [
        [_app("com.apple.mobilephone", "Phone")],
        [*[_app(f"com.example.a{i}", f"A{i}") for i in range(16)], _app("com.example.new", "New")],
    ]
    fake_client = FakeDeviceClient(udid="UDID1", icon_state=live_raw)
    service = DeviceService(store, client_factory=lambda: fake_client)

    # preview_backup reflects saved widgetSlots on the final page.
    bp = await service.preview_backup("UDID1", backup.id)
    assert bp.layout.pages[0].reserved_widget_slots == 8
    assert bp.layout.pages[0].locked is True

    # preview_restore spills com.example.new onto Page 2 instead of overflowing Page 1's 16-slot budget.
    pr = await service.preview_restore("UDID1", backup.id)
    assert pr.validation.ok is True
    assert pr.reconciled_layout.pages[0].reserved_widget_slots == 8
    assert len(pr.reconciled_layout.pages[0].items) == 16
    assert len(pr.reconciled_layout.pages) == 2
    assert [i.id for i in pr.reconciled_layout.pages[1].items] == ["com.example.new"]

    # restore_backup writes the same widget-safe layout and verifies cleanly.
    res = await service.restore_backup("UDID1", backup.id, verify_delay_s=0.01)
    assert res.verified is True
    assert len(fake_client.written_states[0]) == 3  # dock + page 1 + page 2
    assert len(fake_client.written_states[0][1]) == 16
    assert [a["bundleIdentifier"] for a in fake_client.written_states[0][2]] == ["com.example.new"]
