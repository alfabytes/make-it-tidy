from __future__ import annotations

import copy
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import tempfile
import threading
import time
from typing import Any, Literal

from make_it_tidy.categories import _atomic_write_json
from make_it_tidy.colors import extract_clean_wallpaper

DEFAULT_STORAGE_ROOT = Path.home() / "Library/Application Support/MakeItTidy"
BackupReason = Literal["initial", "pre-apply", "manual"]
_VALID_REASONS: frozenset[str] = frozenset({"initial", "pre-apply", "manual"})
_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_ICON_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")
_MAX_BACKUPS = 50

_ID_LOCK = threading.Lock()
_LAST_TS_US = 0


def _validate_segment(value: str, label: str) -> str:
    if not value or value in {".", ".."} or not _SAFE_SEGMENT_RE.fullmatch(value):
        raise ValueError(f"Invalid {label}: {value!r}")
    return value


def _next_backup_timestamp() -> datetime:
    global _LAST_TS_US
    with _ID_LOCK:
        now_us = time.time_ns() // 1000
        if now_us <= _LAST_TS_US:
            now_us = _LAST_TS_US + 1
        _LAST_TS_US = now_us
    seconds, micros = divmod(now_us, 1_000_000)
    return datetime.fromtimestamp(seconds, tz=timezone.utc).replace(microsecond=micros)


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
    )
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def _normalize_for_plist(value: Any) -> Any:
    """Convert timezone-aware datetimes to naive UTC because Python plistlib requires naive datetimes."""
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            return value.astimezone(timezone.utc).replace(tzinfo=None)
        return value
    if isinstance(value, list):
        return [_normalize_for_plist(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_normalize_for_plist(item) for item in value)
    if isinstance(value, dict):
        return {k: _normalize_for_plist(v) for k, v in value.items()}
    return value


def _count_raw_state(raw_state: list[Any]) -> tuple[int, int, int]:
    if not raw_state:
        return (0, 0, 0)
    page_count = max(0, len(raw_state) - 1)
    folder_count = 0
    app_count = 0
    for container in raw_state:
        if not isinstance(container, list):
            continue
        for item in container:
            if not isinstance(item, dict):
                continue
            if item.get("listType") == "folder":
                folder_count += 1
                icon_lists = item.get("iconLists", [])
                if isinstance(icon_lists, list):
                    for sub_page in icon_lists:
                        if isinstance(sub_page, list):
                            app_count += len(sub_page)
            else:
                app_count += 1
    return (page_count, folder_count, app_count)


def _icon_filename(bundle_id: str) -> str:
    prefix = _ICON_SAFE_RE.sub("_", bundle_id).strip("._")[:64] or "icon"
    digest = hashlib.sha256(bundle_id.encode("utf-8")).hexdigest()[:12]
    return f"{prefix}-{digest}.png"


def _parse_iso_dt(raw: str) -> datetime:
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _default_overrides_doc() -> dict[str, Any]:
    return {"categories": {}, "colors": {}, "devices": {}}


def _normalize_overrides_doc(raw: dict[str, Any]) -> dict[str, Any]:
    doc = copy.deepcopy(raw)
    if not isinstance(doc.get("categories"), dict):
        doc["categories"] = {}
    if not isinstance(doc.get("colors"), dict):
        doc["colors"] = {}
    if not isinstance(doc.get("devices"), dict):
        doc["devices"] = {}
    return doc


@dataclass(slots=True)
class BackupMeta:
    id: str
    udid: str
    created_at: str
    reason: BackupReason
    label: str | None
    page_count: int
    folder_count: int
    app_count: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "udid": self.udid,
            "createdAt": self.created_at,
            "reason": self.reason,
            "label": self.label,
            "pageCount": self.page_count,
            "folderCount": self.folder_count,
            "appCount": self.app_count,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> BackupMeta:
        reason = data["reason"]
        if reason not in _VALID_REASONS:
            raise ValueError(f"Invalid backup reason: {reason!r}")
        raw_label = data.get("label")
        return cls(
            id=_validate_segment(str(data["id"]), "backup id"),
            udid=_validate_segment(str(data["udid"]), "udid"),
            created_at=str(data["createdAt"]),
            reason=reason,
            label=str(raw_label) if raw_label is not None else None,
            page_count=int(data["pageCount"]),
            folder_count=int(data["folderCount"]),
            app_count=int(data["appCount"]),
        )


class AppStorage:
    """Local persistent store for lossless plist backups, icon/wallpaper cache, and overrides."""

    def __init__(self, root_dir: Path = DEFAULT_STORAGE_ROOT) -> None:
        self.root_dir = Path(root_dir)
        self.backups_dir = self.root_dir / "backups"
        self.cache_dir = self.root_dir / "cache"
        self.overrides_path = self.root_dir / "overrides.json"
        self.metadata_cache_path = self.root_dir / "metadata_cache.json"

    def _device_backup_dir(self, udid: str) -> Path:
        return self.backups_dir / _validate_segment(udid, "udid")

    def _device_icon_dir(self, udid: str) -> Path:
        return self.cache_dir / _validate_segment(udid, "udid") / "icons"

    def _icon_index_path(self, udid: str) -> Path:
        return self._device_icon_dir(udid) / "icon_index.json"

    def icon_path(self, udid: str, bundle_id: str) -> Path:
        return self._device_icon_dir(udid) / _icon_filename(bundle_id)

    def wallpaper_path(self, udid: str) -> Path:
        return self.cache_dir / _validate_segment(udid, "udid") / "wallpaper.png"

    def clean_wallpaper_path(self, udid: str) -> Path:
        return self.cache_dir / _validate_segment(udid, "udid") / "wallpaper_clean.png"

    def save_backup(
        self,
        udid: str,
        raw_state: list[Any],
        reason: BackupReason,
        label: str | None = None,
    ) -> BackupMeta:
        """Persist a lossless binary plist snapshot and enforce backup retention (max 50, keep initial)."""
        safe_udid = _validate_segment(udid, "udid")
        if reason not in _VALID_REASONS:
            raise ValueError(f"Invalid backup reason: {reason!r}")

        plist_bytes = plistlib.dumps(_normalize_for_plist(raw_state), fmt=plistlib.FMT_BINARY)
        page_count, folder_count, app_count = _count_raw_state(raw_state)

        backup_dir = self._device_backup_dir(safe_udid)
        backup_dir.mkdir(parents=True, exist_ok=True)

        ts = _next_backup_timestamp()
        base_id = f"{reason}-{ts.strftime('%Y%m%d-%H%M%S-%f')}"
        backup_id = base_id
        suffix = 1
        while (backup_dir / f"{backup_id}.plist").exists() or (
            backup_dir / f"{backup_id}.meta.json"
        ).exists():
            backup_id = f"{base_id}-{suffix}"
            suffix += 1

        meta = BackupMeta(
            id=backup_id,
            udid=safe_udid,
            created_at=ts.isoformat(),
            reason=reason,
            label=label,
            page_count=page_count,
            folder_count=folder_count,
            app_count=app_count,
        )
        _atomic_write_bytes(backup_dir / f"{backup_id}.plist", plist_bytes)
        _atomic_write_json(backup_dir / f"{backup_id}.meta.json", meta.to_dict())
        self._prune_backups(safe_udid)
        return meta

    def _prune_backups(self, udid: str) -> None:
        backups = self.list_backups(udid)
        if len(backups) <= _MAX_BACKUPS:
            return

        initials = [b for b in backups if b.reason == "initial"]
        non_initials = [b for b in backups if b.reason != "initial"]
        keep_non_initial = max(0, _MAX_BACKUPS - len(initials))
        to_delete = non_initials[keep_non_initial:]

        backup_dir = self._device_backup_dir(udid)
        for meta in to_delete:
            for ext in (".plist", ".meta.json"):
                target = backup_dir / f"{meta.id}{ext}"
                try:
                    target.unlink()
                except FileNotFoundError:
                    pass

    def ensure_initial_backup(self, udid: str, raw_state: list[Any]) -> BackupMeta | None:
        """Create a permanent 'initial' backup if this device does not have one yet."""
        if any(b.reason == "initial" for b in self.list_backups(udid)):
            return None
        return self.save_backup(udid, raw_state, reason="initial", label="Initial Snapshot")

    def list_backups(self, udid: str) -> list[BackupMeta]:
        """Return backup metadata for a device, newest first."""
        backup_dir = self._device_backup_dir(udid)
        if not backup_dir.exists():
            return []

        items: list[BackupMeta] = []
        for meta_path in backup_dir.glob("*.meta.json"):
            try:
                raw = json.loads(meta_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    items.append(BackupMeta.from_dict(raw))
            except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError):
                continue

        items.sort(key=lambda m: (_parse_iso_dt(m.created_at), m.id), reverse=True)
        return items

    def load_backup(self, udid: str, backup_id: str) -> list[Any]:
        """Load a lossless binary plist snapshot from disk."""
        safe_udid = _validate_segment(udid, "udid")
        safe_id = _validate_segment(backup_id, "backup id")
        plist_path = self._device_backup_dir(safe_udid) / f"{safe_id}.plist"
        raw_bytes = plist_path.read_bytes()
        data = plistlib.loads(raw_bytes)
        if not isinstance(data, list):
            raise ValueError(f"Expected plist list in backup {safe_id!r}, got {type(data).__name__}")
        return data

    def _load_icon_index(self, udid: str) -> dict[str, str | None]:
        index_path = self._icon_index_path(udid)
        if not index_path.exists():
            return {}
        try:
            raw = json.loads(index_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        if not isinstance(raw, dict):
            return {}
        result: dict[str, str | None] = {}
        for key, value in raw.items():
            if isinstance(key, str) and (isinstance(value, str) or value is None):
                result[key] = value
        return result

    def get_cached_icon(
        self,
        udid: str,
        bundle_id: str,
        icon_mod_date: str | None,
    ) -> bytes | None:
        """Return cached PNG bytes if present and iconModDate matches exactly."""
        index = self._load_icon_index(udid)
        if bundle_id not in index or index[bundle_id] != icon_mod_date:
            return None
        path = self.icon_path(udid, bundle_id)
        try:
            return path.read_bytes()
        except FileNotFoundError:
            return None

    def save_cached_icon(
        self,
        udid: str,
        bundle_id: str,
        icon_mod_date: str | None,
        png_bytes: bytes,
    ) -> Path:
        """Atomically persist an icon PNG and record its iconModDate in icon_index.json."""
        path = self.icon_path(udid, bundle_id)
        _atomic_write_bytes(path, png_bytes)
        index = self._load_icon_index(udid)
        index[bundle_id] = icon_mod_date
        _atomic_write_json(self._icon_index_path(udid), index)
        return path

    def save_wallpaper(self, udid: str, png_bytes: bytes) -> Path:
        """Atomically persist the device's cached Home Screen wallpaper PNG."""
        path = self.wallpaper_path(udid)
        _atomic_write_bytes(path, png_bytes)
        clean_path = self.clean_wallpaper_path(udid)
        if clean_path.exists():
            clean_path.unlink(missing_ok=True)
        return path

    def get_clean_wallpaper(self, udid: str) -> bytes | None:
        """Return an icon-free ambient wallpaper PNG derived from cached wallpaper.png."""
        raw_path = self.wallpaper_path(udid)
        if not raw_path.is_file():
            return None
        clean_path = self.clean_wallpaper_path(udid)
        try:
            if clean_path.is_file() and clean_path.stat().st_mtime >= raw_path.stat().st_mtime:
                return clean_path.read_bytes()
        except OSError:
            pass
        cleaned = extract_clean_wallpaper(raw_path.read_bytes())
        _atomic_write_bytes(clean_path, cleaned)
        return cleaned

    def _load_overrides_doc(self, *, strict: bool = False) -> dict[str, Any]:
        if not self.overrides_path.exists():
            return _default_overrides_doc()
        try:
            raw = json.loads(self.overrides_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            if strict:
                raise ValueError(f"Failed to read overrides file {self.overrides_path}: {exc}") from exc
            return _default_overrides_doc()
        if not isinstance(raw, dict):
            if strict:
                raise ValueError(f"Expected JSON object in {self.overrides_path}")
            return _default_overrides_doc()
        return _normalize_overrides_doc(raw)

    def load_overrides(self) -> dict[str, Any]:
        """Load overrides.json while ensuring top-level categories, colors, and devices dicts."""
        return self._load_overrides_doc(strict=False)

    def set_color_override(self, bundle_id: str, bucket: str | None) -> None:
        """Set or clear a manual color bucket override while preserving unrelated keys."""
        doc = self._load_overrides_doc(strict=True)
        colors: dict[str, str] = dict(doc["colors"])
        if bucket is None or not bucket.strip():
            colors.pop(bundle_id, None)
        else:
            colors[bundle_id] = bucket.strip()
        doc["colors"] = colors
        _atomic_write_json(self.overrides_path, doc)

    def load_device_prefs(self, udid: str) -> dict[str, Any]:
        """Return saved per-device preferences (or an empty dict if unset)."""
        doc = self._load_overrides_doc(strict=False)
        prefs = doc["devices"].get(udid)
        if not isinstance(prefs, dict):
            return {}
        return copy.deepcopy(prefs)

    def save_device_prefs(self, udid: str, prefs: dict[str, Any]) -> None:
        """Save per-device preferences while merging widgetSlots keys and preserving unrelated keys/devices."""
        doc = self._load_overrides_doc(strict=True)
        normalized = copy.deepcopy(prefs)
        raw_widget_slots = normalized.get("widgetSlots")
        if raw_widget_slots is not None:
            if not isinstance(raw_widget_slots, dict):
                raise ValueError("device prefs 'widgetSlots' must be a mapping of pageIndex -> int")
            clean_slots: dict[str, int] = {}
            existing_prefs = doc["devices"].get(udid)
            if isinstance(existing_prefs, dict) and isinstance(
                existing_prefs.get("widgetSlots"), dict
            ):
                for existing_key, existing_val in existing_prefs["widgetSlots"].items():
                    if isinstance(existing_key, bool) or isinstance(existing_val, bool):
                        continue
                    try:
                        existing_page = int(existing_key)
                        existing_slots = int(existing_val)
                    except (TypeError, ValueError):
                        continue
                    if existing_page >= 1 and existing_slots >= 0:
                        clean_slots[str(existing_page)] = existing_slots
            for page_key, slot_val in raw_widget_slots.items():
                if isinstance(page_key, bool) or isinstance(slot_val, bool):
                    raise ValueError("widgetSlots keys and values must be integers, not booleans")
                page_idx = int(page_key)
                slots = int(slot_val)
                if page_idx < 1:
                    raise ValueError(f"widgetSlots page index must be >= 1, got {page_idx}")
                if slots < 0:
                    raise ValueError(f"widgetSlots value must be >= 0, got {slots}")
                clean_slots[str(page_idx)] = slots
            normalized["widgetSlots"] = clean_slots
        devices: dict[str, Any] = dict(doc["devices"])
        devices[udid] = normalized
        doc["devices"] = devices
        _atomic_write_json(self.overrides_path, doc)
