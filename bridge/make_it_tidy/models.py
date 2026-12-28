from __future__ import annotations

import copy
from dataclasses import dataclass
from datetime import datetime
from typing import Any

RawItemRegistry = dict[str, dict[str, Any]]


@dataclass(slots=True)
class DeviceMetrics:
    cols: int
    rows: int
    max_pages: int
    dock_max: int
    folder_cols: int
    folder_rows: int
    folder_max_pages: int

    def to_dict(self) -> dict[str, int]:
        return {
            "cols": self.cols,
            "rows": self.rows,
            "maxPages": self.max_pages,
            "dockMax": self.dock_max,
            "folderCols": self.folder_cols,
            "folderRows": self.folder_rows,
            "folderMaxPages": self.folder_max_pages,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> DeviceMetrics:
        return cls(
            cols=int(data["cols"]),
            rows=int(data["rows"]),
            max_pages=int(data["maxPages"]),
            dock_max=int(data["dockMax"]),
            folder_cols=int(data["folderCols"]),
            folder_rows=int(data["folderRows"]),
            folder_max_pages=int(data["folderMaxPages"]),
        )


@dataclass(slots=True)
class AppItem:
    id: str
    bundle_id: str | None
    display_name: str
    is_web_clip: bool
    icon_mod_date: str | None
    raw_key: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "type": "app",
            "id": self.id,
            "bundleId": self.bundle_id,
            "displayName": self.display_name,
            "isWebClip": self.is_web_clip,
            "iconModDate": self.icon_mod_date,
            "rawKey": self.raw_key,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> AppItem:
        item_type = data.get("type")
        if item_type is not None and item_type != "app":
            raise ValueError(f"Expected item type 'app', got {item_type!r}")
        return cls(
            id=str(data["id"]),
            bundle_id=data["bundleId"],
            display_name=str(data["displayName"]),
            is_web_clip=bool(data["isWebClip"]),
            icon_mod_date=data["iconModDate"],
            raw_key=str(data["rawKey"]),
        )


@dataclass(slots=True)
class FolderItem:
    id: str
    display_name: str
    apps: list[AppItem]

    def to_dict(self) -> dict[str, Any]:
        return {
            "type": "folder",
            "id": self.id,
            "displayName": self.display_name,
            "apps": [app.to_dict() for app in self.apps],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> FolderItem:
        item_type = data.get("type")
        if item_type is not None and item_type != "folder":
            raise ValueError(f"Expected item type 'folder', got {item_type!r}")
        return cls(
            id=str(data["id"]),
            display_name=str(data["displayName"]),
            apps=[AppItem.from_dict(app) for app in data["apps"]],
        )


PageItem = AppItem | FolderItem


def page_item_from_dict(data: dict[str, Any]) -> PageItem:
    item_type = data.get("type")
    if item_type == "app":
        return AppItem.from_dict(data)
    if item_type == "folder":
        return FolderItem.from_dict(data)
    raise ValueError(f"Unknown PageItem type discriminator: {item_type!r}")


@dataclass(slots=True)
class PageModel:
    index: int
    items: list[PageItem]
    reserved_widget_slots: int
    locked: bool
    original_widget_page_index: int | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "items": [item.to_dict() for item in self.items],
            "reservedWidgetSlots": self.reserved_widget_slots,
            "locked": self.locked,
            "originalWidgetPageIndex": self.original_widget_page_index,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> PageModel:
        orig_idx = data["originalWidgetPageIndex"]
        return cls(
            index=int(data["index"]),
            items=[page_item_from_dict(item) for item in data["items"]],
            reserved_widget_slots=int(data["reservedWidgetSlots"]),
            locked=bool(data["locked"]),
            original_widget_page_index=int(orig_idx) if orig_idx is not None else None,
        )


@dataclass(slots=True)
class LayoutModel:
    metrics: DeviceMetrics
    dock: list[PageItem]
    dock_locked: bool
    pages: list[PageModel]

    def to_dict(self) -> dict[str, Any]:
        return {
            "metrics": self.metrics.to_dict(),
            "dock": [item.to_dict() for item in self.dock],
            "dockLocked": self.dock_locked,
            "pages": [page.to_dict() for page in self.pages],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> LayoutModel:
        return cls(
            metrics=DeviceMetrics.from_dict(data["metrics"]),
            dock=[page_item_from_dict(item) for item in data["dock"]],
            dock_locked=bool(data["dockLocked"]),
            pages=[PageModel.from_dict(page) for page in data["pages"]],
        )


def strip_trailing_empty_pages(pages: list[PageModel]) -> list[PageModel]:
    """Drop trailing pages that contain neither items nor reserved widget slots."""
    end = len(pages)
    while end > 0 and len(pages[end - 1].items) == 0 and pages[end - 1].reserved_widget_slots == 0:
        end -= 1
    return pages[:end]


def _parse_app_item(raw_item: dict[str, Any], registry: RawItemRegistry) -> AppItem:
    raw_bundle_id = raw_item.get("bundleIdentifier")
    if raw_bundle_id:
        raw_key = str(raw_bundle_id)
        bundle_id: str | None = raw_key
        is_web_clip = False
    else:
        raw_display_id = raw_item.get("displayIdentifier")
        if not raw_display_id:
            raise ValueError(
                f"SpringBoard item missing both bundleIdentifier and displayIdentifier: {raw_item!r}"
            )
        raw_key = str(raw_display_id)
        bundle_id = None
        is_web_clip = True

    raw_mod_date = raw_item.get("iconModDate")
    if isinstance(raw_mod_date, datetime):
        icon_mod_date: str | None = raw_mod_date.isoformat()
    elif isinstance(raw_mod_date, str):
        icon_mod_date = raw_mod_date
    else:
        icon_mod_date = None

    registry[raw_key] = copy.deepcopy(raw_item)
    return AppItem(
        id=raw_key,
        bundle_id=bundle_id,
        display_name=str(raw_item.get("displayName") or raw_key),
        is_web_clip=is_web_clip,
        icon_mod_date=icon_mod_date,
        raw_key=raw_key,
    )


def _parse_item_list(
    raw_items: list[dict[str, Any]],
    folder_id_prefix: str,
    registry: RawItemRegistry,
) -> list[PageItem]:
    parsed: list[PageItem] = []
    for slot_index, raw_item in enumerate(raw_items):
        if raw_item.get("listType") == "folder":
            apps: list[AppItem] = []
            for sub_page in raw_item.get("iconLists", []):
                for sub_item in sub_page:
                    if sub_item.get("listType") == "folder":
                        raise ValueError(
                            f"Nested folder inside folder '{raw_item.get('displayName')}' is not supported"
                        )
                    apps.append(_parse_app_item(sub_item, registry))
            parsed.append(
                FolderItem(
                    id=f"folder-{folder_id_prefix}-{slot_index}",
                    display_name=str(raw_item.get("displayName") or "Folder"),
                    apps=apps,
                )
            )
        else:
            parsed.append(_parse_app_item(raw_item, registry))
    return parsed


def parse_icon_state(
    raw_state: list[list[dict[str, Any]]],
    metrics: DeviceMetrics,
) -> tuple[LayoutModel, RawItemRegistry]:
    """Parse raw SpringBoard icon_state into a LayoutModel and lossless RawItemRegistry."""
    registry: RawItemRegistry = {}
    if not raw_state:
        return (
            LayoutModel(metrics=metrics, dock=[], dock_locked=True, pages=[]),
            registry,
        )

    dock = _parse_item_list(raw_state[0], "dock", registry)
    raw_pages = raw_state[1:]
    slots_per_page = metrics.cols * metrics.rows
    total_pages = len(raw_pages)

    pages: list[PageModel] = []
    for page_index, raw_page in enumerate(raw_pages, start=1):
        items = _parse_item_list(raw_page, f"p{page_index}", registry)
        is_final_page = page_index == total_pages
        if not is_final_page and len(items) < slots_per_page:
            reserved_widget_slots = slots_per_page - len(items)
            locked = True
            original_widget_page_index: int | None = page_index
        else:
            reserved_widget_slots = 0
            locked = False
            original_widget_page_index = None
        pages.append(
            PageModel(
                index=page_index,
                items=items,
                reserved_widget_slots=reserved_widget_slots,
                locked=locked,
                original_widget_page_index=original_widget_page_index,
            )
        )

    return (
        LayoutModel(metrics=metrics, dock=dock, dock_locked=True, pages=pages),
        registry,
    )


def _serialize_app(app: AppItem, registry: RawItemRegistry) -> dict[str, Any]:
    if app.raw_key not in registry:
        raise KeyError(f"Missing raw SpringBoard dict for item '{app.raw_key}'")
    return copy.deepcopy(registry[app.raw_key])


def _serialize_item_list(
    items: list[PageItem],
    folder_capacity: int,
    registry: RawItemRegistry,
) -> list[dict[str, Any]]:
    serialized: list[dict[str, Any]] = []
    for item in items:
        if isinstance(item, FolderItem):
            chunks = [
                [_serialize_app(app, registry) for app in item.apps[i : i + folder_capacity]]
                for i in range(0, len(item.apps), folder_capacity)
            ]
            serialized.append(
                {
                    "listType": "folder",
                    "displayName": item.display_name,
                    "iconLists": chunks,
                }
            )
        else:
            serialized.append(_serialize_app(item, registry))
    return serialized


def serialize_icon_state(
    layout: LayoutModel,
    registry: RawItemRegistry,
) -> list[list[dict[str, Any]]]:
    """Serialize a LayoutModel back to SpringBoard icon_state using verbatim registry dicts."""
    folder_capacity = layout.metrics.folder_cols * layout.metrics.folder_rows
    if folder_capacity <= 0:
        raise ValueError(f"Invalid folder capacity: {folder_capacity}")

    dock_out = _serialize_item_list(layout.dock, folder_capacity, registry)
    effective_pages = strip_trailing_empty_pages(layout.pages)
    pages_out = [
        _serialize_item_list(page.items, folder_capacity, registry)
        for page in effective_pages
    ]
    return [dock_out, *pages_out]


def all_item_ids(layout: LayoutModel) -> list[str]:
    """Return every AppItem ID in dock, pages, and folders (preserving duplicates)."""
    ids: list[str] = []
    for container in (layout.dock, *(page.items for page in layout.pages)):
        for item in container:
            if isinstance(item, FolderItem):
                ids.extend(app.id for app in item.apps)
            else:
                ids.append(item.id)
    return ids
