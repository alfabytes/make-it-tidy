from __future__ import annotations

import asyncio
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
import inspect
from typing import Any, Literal, Protocol

from pymobiledevice3 import usbmux
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.installation_proxy import InstallationProxyService
from pymobiledevice3.services.springboard import SpringBoardServicesService

from make_it_tidy.models import (
    AppItem,
    DeviceMetrics,
    FolderItem,
    LayoutModel,
    RawItemRegistry,
    all_item_ids,
    parse_icon_state,
    serialize_icon_state,
    strip_trailing_empty_pages,
)
from make_it_tidy.reconcile import ReconciliationDelta, reconcile_layout
from make_it_tidy.storage import AppStorage, BackupMeta
from make_it_tidy.validate import ValidationResult, validate_layout

ConnectionType = Literal["USB", "Network"]

_REQUIRED_METRIC_KEYS: tuple[tuple[str, str], ...] = (
    ("cols", "homeScreenIconColumns"),
    ("rows", "homeScreenIconRows"),
    ("max_pages", "homeScreenIconMaxPages"),
    ("dock_max", "homeScreenIconDockMaxCount"),
    ("folder_cols", "homeScreenIconFolderColumns"),
    ("folder_rows", "homeScreenIconFolderRows"),
    ("folder_max_pages", "homeScreenIconFolderMaxPages"),
)


class MuxDeviceLike(Protocol):
    serial: str
    connection_type: str


class DeviceSessionProtocol(Protocol):
    @property
    def device_info(self) -> dict[str, Any]: ...

    async def get_homescreen_icon_metrics(self) -> dict[str, Any]: ...

    async def get_icon_state(self, format_version: str = "2") -> list[Any]: ...

    async def set_icon_state(self, newstate: list[Any]) -> None: ...

    async def get_icon_pngdata(self, bundle_id: str) -> bytes: ...

    async def get_wallpaper_preview_image(self, wallpaper_name: str = "homescreen") -> bytes: ...

    async def get_installed_user_apps(self) -> dict[str, dict[str, Any]]: ...


class DeviceClientProtocol(Protocol):
    async def list_devices(self) -> list[MuxDeviceLike]: ...

    def connect(
        self,
        udid: str,
        connection_type: str | None = None,
        autopair: bool = True,
        pair_timeout: float | None = 10.0,
    ) -> AbstractAsyncContextManager[DeviceSessionProtocol]: ...


class LayoutValidationError(ValueError):
    """Raised when a reconciled layout fails hard pre-write validation gates."""

    def __init__(self, validation: ValidationResult) -> None:
        self.validation = validation
        detail = "; ".join(validation.errors) or "Layout validation failed."
        super().__init__(detail)


@dataclass(slots=True)
class DeviceSummary:
    udid: str
    name: str
    product_type: str
    product_version: str
    connection_type: ConnectionType
    available_connections: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "udid": self.udid,
            "name": self.name,
            "productType": self.product_type,
            "productVersion": self.product_version,
            "connectionType": self.connection_type,
            "availableConnections": list(self.available_connections),
        }


@dataclass(slots=True)
class PullResult:
    device: DeviceSummary
    layout: LayoutModel
    raw_registry: RawItemRegistry
    app_library_only_ids: list[str]
    wallpaper_available: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "device": self.device.to_dict(),
            "layout": self.layout.to_dict(),
            "appLibraryOnlyIds": list(self.app_library_only_ids),
            "wallpaperAvailable": self.wallpaper_available,
        }


@dataclass(slots=True)
class BackupPreviewResult:
    layout: LayoutModel
    missing_ids: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "layout": self.layout.to_dict(),
            "missingIds": list(self.missing_ids),
        }


@dataclass(slots=True)
class PreviewApplyResult:
    reconciled_layout: LayoutModel
    delta: ReconciliationDelta
    validation: ValidationResult
    live_layout: LayoutModel
    app_library_only_ids: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "reconciledLayout": self.reconciled_layout.to_dict(),
            "delta": self.delta.to_dict(),
            "validation": self.validation.to_dict(),
            "liveLayout": self.live_layout.to_dict(),
            "appLibraryOnlyIds": list(self.app_library_only_ids),
        }


@dataclass(slots=True)
class ApplyResult:
    verified: bool
    timed_out_write: bool
    backup_id: str
    delta: ReconciliationDelta
    readback_layout: LayoutModel
    mismatch_reason: str | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "verified": self.verified,
            "timedOutWrite": self.timed_out_write,
            "backupId": self.backup_id,
            "delta": self.delta.to_dict(),
            "readbackLayout": self.readback_layout.to_dict(),
            "mismatchReason": self.mismatch_reason,
        }


class Pymobiledevice3Session:
    """Thin async wrapper around a single pymobiledevice3 lockdown session."""

    def __init__(self, lockdown: Any, stack: AsyncExitStack) -> None:
        self._lockdown = lockdown
        self._stack = stack
        self._sbs: SpringBoardServicesService | None = None

    @property
    def device_info(self) -> dict[str, Any]:
        info = self._lockdown.short_info
        return dict(info) if isinstance(info, dict) else {}

    async def _ensure_sbs(self) -> SpringBoardServicesService:
        if self._sbs is None:
            self._sbs = await self._stack.enter_async_context(
                SpringBoardServicesService(lockdown=self._lockdown)
            )
        return self._sbs

    async def get_homescreen_icon_metrics(self) -> dict[str, Any]:
        sbs = await self._ensure_sbs()
        return await sbs.get_homescreen_icon_metrics()

    async def get_icon_state(self, format_version: str = "2") -> list[Any]:
        sbs = await self._ensure_sbs()
        return await sbs.get_icon_state(format_version=format_version)

    async def set_icon_state(self, newstate: list[Any]) -> None:
        sbs = await self._ensure_sbs()
        await sbs.set_icon_state(newstate)

    async def get_icon_pngdata(self, bundle_id: str) -> bytes:
        sbs = await self._ensure_sbs()
        return await sbs.get_icon_pngdata(bundle_id)

    async def get_wallpaper_preview_image(self, wallpaper_name: str = "homescreen") -> bytes:
        sbs = await self._ensure_sbs()
        return await sbs.get_wallpaper_preview_image(wallpaper_name)

    async def get_installed_user_apps(self) -> dict[str, dict[str, Any]]:
        async with InstallationProxyService(lockdown=self._lockdown) as ip:
            return await ip.get_apps(application_type="User", calculate_sizes=False)


class Pymobiledevice3Client:
    """Production DeviceClientProtocol backed by pymobiledevice3 async APIs."""

    async def list_devices(self) -> list[MuxDeviceLike]:
        return list(await usbmux.list_devices())

    @asynccontextmanager
    async def connect(
        self,
        udid: str,
        connection_type: str | None = None,
        autopair: bool = True,
        pair_timeout: float | None = 10.0,
    ):
        lockdown = await create_using_usbmux(
            serial=udid,
            connection_type=connection_type,
            autopair=autopair,
            pair_timeout=pair_timeout,
        )
        try:
            async with AsyncExitStack() as stack:
                yield Pymobiledevice3Session(lockdown, stack)
        finally:
            close_result = lockdown.close()
            if inspect.isawaitable(close_result):
                await close_result


def metrics_from_springboard(raw_metrics: dict[str, Any]) -> DeviceMetrics:
    """Convert SpringBoard getHomeScreenIconMetrics response into DeviceMetrics."""
    parsed: dict[str, int] = {}
    for field_name, sb_key in _REQUIRED_METRIC_KEYS:
        if sb_key not in raw_metrics:
            raise ValueError(f"Missing SpringBoard metric key: {sb_key!r}")
        value = int(raw_metrics[sb_key])
        if value <= 0:
            raise ValueError(f"SpringBoard metric {sb_key!r} must be positive, got {value}")
        parsed[field_name] = value
    return DeviceMetrics(**parsed)


def _normalize_udid(serial: str) -> str:
    return serial.replace("-", "").lower()


def _ordered_connections(connections: set[str]) -> list[str]:
    ordered: list[str] = []
    if "USB" in connections:
        ordered.append("USB")
    if "Network" in connections:
        ordered.append("Network")
    for conn in sorted(connections):
        if conn not in ordered:
            ordered.append(conn)
    return ordered


def _preferred_connection(available: list[str]) -> ConnectionType:
    return "USB" if "USB" in available else "Network"


def _compute_app_library_only_ids(
    installed_user_apps: dict[str, dict[str, Any]],
    layout: LayoutModel,
) -> list[str]:
    layout_bundle_ids: set[str] = set()
    for container in (layout.dock, *(page.items for page in layout.pages)):
        for item in container:
            if isinstance(item, FolderItem):
                for app in item.apps:
                    if app.bundle_id:
                        layout_bundle_ids.add(app.bundle_id)
            elif item.bundle_id:
                layout_bundle_ids.add(item.bundle_id)
    return sorted(set(installed_user_apps.keys()) - layout_bundle_ids)


def _item_signature(item: AppItem | FolderItem) -> tuple[Any, ...]:
    if isinstance(item, FolderItem):
        return ("folder", item.display_name, tuple(app.id for app in item.apps))
    return ("app", item.id)


def _layout_signature(
    layout: LayoutModel,
) -> tuple[tuple[tuple[Any, ...], ...], tuple[tuple[tuple[Any, ...], ...], ...]]:
    dock_sig = tuple(_item_signature(item) for item in layout.dock)
    effective_pages = strip_trailing_empty_pages(layout.pages)
    pages_sig = tuple(
        tuple(_item_signature(item) for item in page.items) for page in effective_pages
    )
    return dock_sig, pages_sig


def _describe_slot(sig: tuple[Any, ...]) -> str:
    if sig[0] == "folder":
        return f"folder '{sig[1]}' ({list(sig[2])})"
    return f"app '{sig[1]}'"


def _diff_container(
    label: str,
    expected: tuple[tuple[Any, ...], ...],
    actual: tuple[tuple[Any, ...], ...],
) -> str | None:
    if len(expected) != len(actual):
        return f"{label} item count mismatch: expected {len(expected)}, got {len(actual)}."
    for idx, (exp_item, act_item) in enumerate(zip(expected, actual), start=1):
        if exp_item != act_item:
            return (
                f"{label} slot {idx} mismatch: "
                f"expected {_describe_slot(exp_item)}, got {_describe_slot(act_item)}."
            )
    return None


def _diff_layouts(expected: LayoutModel, actual: LayoutModel) -> str | None:
    exp_dock, exp_pages = _layout_signature(expected)
    act_dock, act_pages = _layout_signature(actual)

    dock_diff = _diff_container("Dock", exp_dock, act_dock)
    if dock_diff is not None:
        return dock_diff

    if len(exp_pages) != len(act_pages):
        return f"Page count mismatch: expected {len(exp_pages)}, got {len(act_pages)}."

    for page_idx, (exp_page, act_page) in enumerate(zip(exp_pages, act_pages), start=1):
        page_diff = _diff_container(f"Page {page_idx}", exp_page, act_page)
        if page_diff is not None:
            return page_diff
    return None


def _build_device_summary(
    udid: str,
    device_info: dict[str, Any],
    connection_type: ConnectionType,
    available_connections: list[str],
) -> DeviceSummary:
    return DeviceSummary(
        udid=udid,
        name=str(device_info.get("DeviceName") or udid),
        product_type=str(device_info.get("ProductType") or ""),
        product_version=str(device_info.get("ProductVersion") or ""),
        connection_type=connection_type,
        available_connections=available_connections,
    )


class DeviceService:
    """Async iPhone device service wrapping pymobiledevice3 behind an injectable client."""

    def __init__(
        self,
        storage: AppStorage,
        client_factory: Callable[[], DeviceClientProtocol] | None = None,
        *,
        probe_timeout_s: float = 3.0,
    ) -> None:
        self.storage = storage
        self._client_factory: Callable[[], DeviceClientProtocol] = (
            client_factory if client_factory is not None else Pymobiledevice3Client
        )
        self._probe_timeout_s = probe_timeout_s
        self._canonical_udid_cache: dict[str, str] = {}

    def _cache_canonical_udid(self, serial: str, *, prefer: bool = False) -> None:
        key = _normalize_udid(serial)
        if prefer or key not in self._canonical_udid_cache:
            self._canonical_udid_cache[key] = serial

    def _find_cached_udid_on_disk(self, target_key: str) -> str | None:
        for base_dir in (self.storage.cache_dir, self.storage.backups_dir):
            if not base_dir.is_dir():
                continue
            try:
                entries = sorted(base_dir.iterdir(), key=lambda p: p.name)
            except OSError:
                continue
            for entry in entries:
                if entry.is_dir() and _normalize_udid(entry.name) == target_key:
                    return entry.name
        return None

    def _apply_widget_slot_prefs(self, udid: str, layout: LayoutModel) -> LayoutModel:
        prefs = self.storage.load_device_prefs(udid)
        widget_slots = prefs.get("widgetSlots")
        if not isinstance(widget_slots, dict):
            return layout

        slots_per_page = layout.metrics.cols * layout.metrics.rows
        for page in layout.pages:
            str_key = str(page.index)
            if str_key in widget_slots:
                raw_slots = widget_slots[str_key]
            elif page.index in widget_slots:
                raw_slots = widget_slots[page.index]
            else:
                continue

            if isinstance(raw_slots, bool):
                raise ValueError(f"Invalid widgetSlots value for page {page.index}: {raw_slots!r}")
            reserved = int(raw_slots)
            if reserved < 0 or reserved > slots_per_page:
                raise ValueError(
                    f"Saved widgetSlots={reserved} for page {page.index} out of range 0..{slots_per_page}"
                )

            was_reserved = page.reserved_widget_slots > 0
            page.reserved_widget_slots = reserved
            if reserved > 0:
                page.original_widget_page_index = page.index
                if not was_reserved:
                    page.locked = True
            else:
                page.original_widget_page_index = None
                page.locked = False
        return layout

    async def _discover_device_connections(
        self,
        client: DeviceClientProtocol,
        udid: str,
    ) -> tuple[str, list[str]]:
        target_key = _normalize_udid(udid)
        raw_devices = await client.list_devices()
        connections: set[str] = set()
        canonical_serial = udid
        saw_usb = False
        saw_usb_by_key: dict[str, bool] = {}
        for entry in raw_devices:
            entry_key = _normalize_udid(entry.serial)
            entry_is_usb = entry.connection_type == "USB"
            if entry_is_usb and not saw_usb_by_key.get(entry_key, False):
                self._cache_canonical_udid(entry.serial, prefer=True)
                saw_usb_by_key[entry_key] = True
            else:
                self._cache_canonical_udid(entry.serial)
            if entry_key != target_key:
                continue
            connections.add(entry.connection_type)
            if entry_is_usb and not saw_usb:
                canonical_serial = entry.serial
                saw_usb = True
            elif not saw_usb:
                canonical_serial = entry.serial
        return canonical_serial, _ordered_connections(connections)

    async def _resolve_connection(
        self,
        client: DeviceClientProtocol,
        udid: str,
        connection_type: str | None,
    ) -> tuple[str, ConnectionType, list[str]]:
        if connection_type is not None and connection_type not in ("USB", "Network"):
            raise ValueError(
                f"Invalid connection_type {connection_type!r}; expected 'USB', 'Network', or None."
            )
        canonical_serial, available = await self._discover_device_connections(client, udid)
        if connection_type is not None:
            resolved: ConnectionType = "USB" if connection_type == "USB" else "Network"
            return canonical_serial, resolved, available
        if available:
            return canonical_serial, _preferred_connection(available), available
        return canonical_serial, "USB", []

    async def _read_live_snapshot(
        self,
        session: DeviceSessionProtocol,
        udid: str,
    ) -> tuple[LayoutModel, RawItemRegistry, list[Any], list[str]]:
        raw_metrics = await session.get_homescreen_icon_metrics()
        metrics = metrics_from_springboard(raw_metrics)
        raw_state = await session.get_icon_state(format_version="2")
        layout, registry = parse_icon_state(raw_state, metrics)
        layout = self._apply_widget_slot_prefs(udid, layout)
        installed_apps = await session.get_installed_user_apps()
        app_library_only_ids = _compute_app_library_only_ids(installed_apps, layout)
        return layout, registry, raw_state, app_library_only_ids

    async def resolve_canonical_udid(self, udid: str) -> str:
        """Resolve a UDID (case/hyphen-insensitive) using cache, usbmux, then local disk dirs."""
        key = _normalize_udid(udid)
        cached = self._canonical_udid_cache.get(key)
        if cached is not None:
            return cached

        client = self._client_factory()
        try:
            canonical_serial, available = await self._discover_device_connections(client, udid)
            if available:
                return canonical_serial
        except Exception:
            pass

        disk_match = self._find_cached_udid_on_disk(key)
        if disk_match is not None:
            self._canonical_udid_cache[key] = disk_match
            return disk_match
        return udid

    def _build_preview_from_live(
        self,
        target_layout: LayoutModel,
        live_layout: LayoutModel,
        app_library_only_ids: list[str],
    ) -> PreviewApplyResult:
        reconciled_layout, delta = reconcile_layout(target_layout, live_layout)
        validation = validate_layout(
            reconciled_layout,
            all_item_ids(live_layout),
            app_library_only_ids=app_library_only_ids,
        )
        return PreviewApplyResult(
            reconciled_layout=reconciled_layout,
            delta=delta,
            validation=validation,
            live_layout=live_layout,
            app_library_only_ids=app_library_only_ids,
        )

    async def _prepare_apply(
        self,
        session: DeviceSessionProtocol,
        udid: str,
        target_layout: LayoutModel,
    ) -> tuple[PreviewApplyResult, RawItemRegistry, list[Any]]:
        live_layout, live_registry, live_raw_state, app_library_only_ids = (
            await self._read_live_snapshot(session, udid)
        )
        preview = self._build_preview_from_live(
            target_layout, live_layout, app_library_only_ids
        )
        return preview, live_registry, live_raw_state

    async def _run_apply(
        self,
        udid: str,
        target_layout: LayoutModel | None,
        raw_backup: list[Any] | None,
        connection_type: str | None = None,
        write_timeout_s: float = 15.0,
        verify_delay_s: float = 1.5,
    ) -> ApplyResult:
        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)
        timed_out_write = False

        async with client.connect(serial, connection_type=resolved_conn) as session:
            live_layout, live_registry, live_raw_state, app_library_only_ids = (
                await self._read_live_snapshot(session, serial)
            )
            if raw_backup is not None:
                effective_target, _ = parse_icon_state(raw_backup, live_layout.metrics)
                effective_target = self._apply_widget_slot_prefs(serial, effective_target)
            else:
                assert target_layout is not None
                effective_target = target_layout
            preview = self._build_preview_from_live(
                effective_target, live_layout, app_library_only_ids
            )
            if not preview.validation.ok:
                raise LayoutValidationError(preview.validation)

            backup = self.storage.save_backup(serial, live_raw_state, reason="pre-apply")
            payload = serialize_icon_state(preview.reconciled_layout, live_registry)

            try:
                await asyncio.wait_for(
                    session.set_icon_state(payload),
                    timeout=write_timeout_s,
                )
            except TimeoutError:
                timed_out_write = True

        await asyncio.sleep(verify_delay_s)

        async with client.connect(serial, connection_type=resolved_conn) as readback_session:
            readback_metrics = metrics_from_springboard(
                await readback_session.get_homescreen_icon_metrics()
            )
            readback_raw_state = await readback_session.get_icon_state(format_version="2")
            readback_layout, _ = parse_icon_state(readback_raw_state, readback_metrics)
            readback_layout = self._apply_widget_slot_prefs(serial, readback_layout)

        mismatch_reason = _diff_layouts(preview.reconciled_layout, readback_layout)
        return ApplyResult(
            verified=mismatch_reason is None,
            timed_out_write=timed_out_write,
            backup_id=backup.id,
            delta=preview.delta,
            readback_layout=readback_layout,
            mismatch_reason=mismatch_reason,
        )

    async def list_devices(self) -> list[DeviceSummary]:
        """List connected iPhones, deduplicating by UDID and preferring USB over Network."""
        client = self._client_factory()
        raw_devices = await client.list_devices()

        grouped: dict[str, tuple[str, set[str]]] = {}
        order: list[str] = []
        for entry in raw_devices:
            key = _normalize_udid(entry.serial)
            if key not in grouped:
                grouped[key] = (entry.serial, {entry.connection_type})
                order.append(key)
            else:
                existing_serial, conns = grouped[key]
                if entry.connection_type == "USB" and "USB" not in conns:
                    existing_serial = entry.serial
                conns.add(entry.connection_type)
                grouped[key] = (existing_serial, conns)

        summaries: list[DeviceSummary] = []
        for key in order:
            serial, conns = grouped[key]
            self._cache_canonical_udid(serial, prefer=True)
            available = _ordered_connections(conns)
            preferred = _preferred_connection(available)

            async def _probe_info(
                target_serial: str = serial,
                target_conn: ConnectionType = preferred,
            ) -> dict[str, Any]:
                async with client.connect(
                    target_serial,
                    connection_type=target_conn,
                    autopair=False,
                    pair_timeout=0.0,
                ) as session:
                    return dict(session.device_info)

            try:
                device_info = await asyncio.wait_for(
                    _probe_info(),
                    timeout=self._probe_timeout_s,
                )
            except Exception:
                device_info = {"DeviceName": "Locked iPhone"}
            summaries.append(_build_device_summary(serial, device_info, preferred, available))
        return summaries

    async def pull_device(
        self,
        udid: str,
        connection_type: str | None = None,
    ) -> PullResult:
        """Pull live metrics, icon state, App Library delta, and wallpaper preview from an iPhone."""
        client = self._client_factory()
        serial, resolved_conn, available = await self._resolve_connection(
            client, udid, connection_type
        )
        async with client.connect(serial, connection_type=resolved_conn) as session:
            layout, raw_registry, raw_state, app_library_only_ids = (
                await self._read_live_snapshot(session, serial)
            )
            wallpaper_available = False
            try:
                wallpaper_bytes = await session.get_wallpaper_preview_image("homescreen")
                if wallpaper_bytes:
                    self.storage.save_wallpaper(serial, wallpaper_bytes)
                    wallpaper_available = True
            except Exception:
                wallpaper_available = False
            summary = _build_device_summary(
                serial, session.device_info, resolved_conn, available
            )

        self.storage.ensure_initial_backup(serial, raw_state)
        return PullResult(
            device=summary,
            layout=layout,
            raw_registry=raw_registry,
            app_library_only_ids=app_library_only_ids,
            wallpaper_available=wallpaper_available,
        )

    async def fetch_missing_icons(
        self,
        udid: str,
        items: list[AppItem],
        connection_type: str | None = None,
    ) -> dict[str, bool]:
        """Fetch and cache any missing or stale app icon PNGs from SpringBoard."""
        results: dict[str, bool] = {}
        missing_by_bundle: dict[str, tuple[str | None, list[str]]] = {}

        if not any(not item.is_web_clip and item.bundle_id for item in items):
            if connection_type is not None and connection_type not in ("USB", "Network"):
                raise ValueError(
                    f"Invalid connection_type {connection_type!r}; expected 'USB', 'Network', or None."
                )
            return {item.id: False for item in items}

        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)

        for item in items:
            if item.is_web_clip or not item.bundle_id:
                results[item.id] = False
                continue
            cached = self.storage.get_cached_icon(serial, item.bundle_id, item.icon_mod_date)
            if cached is not None:
                results[item.id] = True
                continue
            entry = missing_by_bundle.get(item.bundle_id)
            if entry is None:
                missing_by_bundle[item.bundle_id] = (item.icon_mod_date, [item.id])
            else:
                entry[1].append(item.id)

        if not missing_by_bundle:
            return results

        async with client.connect(serial, connection_type=resolved_conn) as session:
            for bundle_id, (icon_mod_date, item_ids) in missing_by_bundle.items():
                try:
                    png_bytes = await session.get_icon_pngdata(bundle_id)
                    if png_bytes:
                        self.storage.save_cached_icon(serial, bundle_id, icon_mod_date, png_bytes)
                        ok = True
                    else:
                        ok = False
                except Exception:
                    ok = False
                for item_id in item_ids:
                    results[item_id] = ok
        return results

    async def preview_apply(
        self,
        udid: str,
        target_layout: LayoutModel,
        connection_type: str | None = None,
    ) -> PreviewApplyResult:
        """Run live-read + reconcile + validate without creating a backup or writing to the device."""
        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)
        async with client.connect(serial, connection_type=resolved_conn) as session:
            preview, _, _ = await self._prepare_apply(session, serial, target_layout)
        return preview

    async def create_manual_backup(
        self,
        udid: str,
        label: str | None = None,
        connection_type: str | None = None,
    ) -> BackupMeta:
        """Read verbatim live icon_state from SpringBoard and save a manual backup without side effects."""
        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)
        async with client.connect(serial, connection_type=resolved_conn) as session:
            raw_state = await session.get_icon_state(format_version="2")
        return self.storage.save_backup(serial, raw_state, reason="manual", label=label)

    async def preview_backup(
        self,
        udid: str,
        backup_id: str,
        connection_type: str | None = None,
    ) -> BackupPreviewResult:
        """Parse a saved backup against live metrics/apps in a single read-only session."""
        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)
        raw_backup = self.storage.load_backup(serial, backup_id)
        async with client.connect(serial, connection_type=resolved_conn) as session:
            live_layout, _, _, _ = await self._read_live_snapshot(session, serial)
        backup_layout, _ = parse_icon_state(raw_backup, live_layout.metrics)
        backup_layout = self._apply_widget_slot_prefs(serial, backup_layout)
        live_ids = set(all_item_ids(live_layout))
        missing_ids = [
            item_id
            for item_id in dict.fromkeys(all_item_ids(backup_layout))
            if item_id not in live_ids
        ]
        return BackupPreviewResult(layout=backup_layout, missing_ids=missing_ids)

    async def preview_restore(
        self,
        udid: str,
        backup_id: str,
        connection_type: str | None = None,
    ) -> PreviewApplyResult:
        """Reconcile and validate a saved backup against live state in a single read-only session."""
        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)
        raw_backup = self.storage.load_backup(serial, backup_id)
        async with client.connect(serial, connection_type=resolved_conn) as session:
            live_layout, _, _, app_library_only_ids = await self._read_live_snapshot(
                session, serial
            )
            backup_layout, _ = parse_icon_state(raw_backup, live_layout.metrics)
            backup_layout = self._apply_widget_slot_prefs(serial, backup_layout)
            return self._build_preview_from_live(
                backup_layout, live_layout, app_library_only_ids
            )

    async def restore_backup(
        self,
        udid: str,
        backup_id: str,
        connection_type: str | None = None,
        write_timeout_s: float = 15.0,
        verify_delay_s: float = 1.5,
    ) -> ApplyResult:
        """Restore a saved backup using a single write session plus fresh readback verification."""
        client = self._client_factory()
        serial, resolved_conn, _ = await self._resolve_connection(client, udid, connection_type)
        raw_backup = self.storage.load_backup(serial, backup_id)
        return await self._run_apply(
            serial,
            target_layout=None,
            raw_backup=raw_backup,
            connection_type=resolved_conn,
            write_timeout_s=write_timeout_s,
            verify_delay_s=verify_delay_s,
        )

    async def apply_layout(
        self,
        udid: str,
        target_layout: LayoutModel,
        connection_type: str | None = None,
        write_timeout_s: float = 15.0,
        verify_delay_s: float = 1.5,
    ) -> ApplyResult:
        """Reconcile, validate, back up live state, write via SpringBoard, and verify via fresh readback."""
        return await self._run_apply(
            udid,
            target_layout=target_layout,
            raw_backup=None,
            connection_type=connection_type,
            write_timeout_s=write_timeout_s,
            verify_delay_s=verify_delay_s,
        )
