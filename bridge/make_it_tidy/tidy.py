from __future__ import annotations

import copy
import re
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any, Literal

from make_it_tidy.colors import COLOR_BUCKETS, ColorInfo
from make_it_tidy.models import (
    AppItem,
    FolderItem,
    LayoutModel,
    PageItem,
    PageModel,
    all_item_ids,
)

TidyMode = Literal[
    "category",
    "color_folders",
    "color_rainbow",
    "alphabetical",
    "apple_vs_third_party",
    "loose_only",
]
SingletonBehavior = Literal["loose", "other_folder"]
SortInsideFolder = Literal["az", "color"]
AlphabeticalStyle = Literal["flat", "letter_folders"]
AppleThirdPartyMode = Literal["category", "az"]
LooseOnlyGroupBy = Literal["category", "color"]

_VALID_MODES: tuple[str, ...] = (
    "category",
    "color_folders",
    "color_rainbow",
    "alphabetical",
    "apple_vs_third_party",
    "loose_only",
)
_VALID_SINGLETON_BEHAVIORS: tuple[str, ...] = ("loose", "other_folder")
_VALID_SORT_INSIDE_FOLDER: tuple[str, ...] = ("az", "color")
_VALID_ALPHABETICAL_STYLES: tuple[str, ...] = ("flat", "letter_folders")
_VALID_APPLE_THIRD_PARTY_MODES: tuple[str, ...] = ("category", "az")
_VALID_LOOSE_ONLY_GROUP_BY: tuple[str, ...] = ("category", "color")

_LETTER_BUCKETS: tuple[str, ...] = ("A–F", "G–M", "N–S", "T–Z", "#")
_COLOR_BUCKET_INDEX: dict[str, int] = {name: idx for idx, name in enumerate(COLOR_BUCKETS)}
_NEUTRAL_LIGHTNESS = round(136 / 255, 4)
_NEUTRAL_COLOR = ColorInfo(
    bucket="White & Light",
    primary_hue_bucket="White & Light",
    hex_color="#888888",
    hue=None,
    lightness=_NEUTRAL_LIGHTNESS,
    is_multicolor=False,
    rainbow_sort_key=(0, round(-_NEUTRAL_LIGHTNESS, 4), 0.0),
)
_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _require_choice(field_name: str, value: Any, choices: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in choices:
        raise ValueError(
            f"Invalid {field_name}={value!r}; expected one of {choices}."
        )
    return value


def _require_bool(field_name: str, value: Any) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"Invalid {field_name}={value!r}; expected a boolean.")
    return value


def _require_positive_int(field_name: str, value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"Invalid {field_name}={value!r}; expected an integer >= 1.")
    return value


@dataclass(slots=True)
class AppEnrichment:
    category: str
    color: ColorInfo
    is_apple: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "category": self.category,
            "color": self.color.to_dict(),
            "isApple": self.is_apple,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> AppEnrichment:
        raw_color = data["color"]
        if not isinstance(raw_color, dict):
            raise ValueError(f"Expected 'color' object dict, got {type(raw_color).__name__}.")
        return cls(
            category=str(data["category"]),
            color=ColorInfo.from_dict(raw_color),
            is_apple=bool(data["isApple"]),
        )


@dataclass(slots=True)
class TidyOptions:
    mode: TidyMode
    min_folder_size: int = 2
    singleton_behavior: SingletonBehavior = "loose"
    sort_inside_folder: SortInsideFolder = "az"
    merge_duplicate_folders: bool = True
    keep_multicolor_bucket: bool = True
    alphabetical_style: AlphabeticalStyle = "letter_folders"
    apple_third_party_mode: AppleThirdPartyMode = "category"
    loose_only_group_by: LooseOnlyGroupBy = "category"
    exclude_apple_apps: bool = False

    def __post_init__(self) -> None:
        _require_choice("mode", self.mode, _VALID_MODES)
        _require_positive_int("minFolderSize", self.min_folder_size)
        _require_choice(
            "singletonBehavior", self.singleton_behavior, _VALID_SINGLETON_BEHAVIORS
        )
        _require_choice(
            "sortInsideFolder", self.sort_inside_folder, _VALID_SORT_INSIDE_FOLDER
        )
        _require_bool("mergeDuplicateFolders", self.merge_duplicate_folders)
        _require_bool("keepMulticolorBucket", self.keep_multicolor_bucket)
        _require_choice(
            "alphabeticalStyle", self.alphabetical_style, _VALID_ALPHABETICAL_STYLES
        )
        _require_choice(
            "appleThirdPartyMode",
            self.apple_third_party_mode,
            _VALID_APPLE_THIRD_PARTY_MODES,
        )
        _require_choice(
            "looseOnlyGroupBy", self.loose_only_group_by, _VALID_LOOSE_ONLY_GROUP_BY
        )
        _require_bool("excludeAppleApps", self.exclude_apple_apps)

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "minFolderSize": self.min_folder_size,
            "singletonBehavior": self.singleton_behavior,
            "sortInsideFolder": self.sort_inside_folder,
            "mergeDuplicateFolders": self.merge_duplicate_folders,
            "keepMulticolorBucket": self.keep_multicolor_bucket,
            "alphabeticalStyle": self.alphabetical_style,
            "appleThirdPartyMode": self.apple_third_party_mode,
            "looseOnlyGroupBy": self.loose_only_group_by,
            "excludeAppleApps": self.exclude_apple_apps,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> TidyOptions:
        return cls(
            mode=_require_choice("mode", data.get("mode"), _VALID_MODES),  # type: ignore[arg-type]
            min_folder_size=_require_positive_int(
                "minFolderSize", data.get("minFolderSize", 2)
            ),
            singleton_behavior=_require_choice(  # type: ignore[arg-type]
                "singletonBehavior",
                data.get("singletonBehavior", "loose"),
                _VALID_SINGLETON_BEHAVIORS,
            ),
            sort_inside_folder=_require_choice(  # type: ignore[arg-type]
                "sortInsideFolder",
                data.get("sortInsideFolder", "az"),
                _VALID_SORT_INSIDE_FOLDER,
            ),
            merge_duplicate_folders=_require_bool(
                "mergeDuplicateFolders", data.get("mergeDuplicateFolders", True)
            ),
            keep_multicolor_bucket=_require_bool(
                "keepMulticolorBucket", data.get("keepMulticolorBucket", True)
            ),
            alphabetical_style=_require_choice(  # type: ignore[arg-type]
                "alphabeticalStyle",
                data.get("alphabeticalStyle", "letter_folders"),
                _VALID_ALPHABETICAL_STYLES,
            ),
            apple_third_party_mode=_require_choice(  # type: ignore[arg-type]
                "appleThirdPartyMode",
                data.get("appleThirdPartyMode", "category"),
                _VALID_APPLE_THIRD_PARTY_MODES,
            ),
            loose_only_group_by=_require_choice(  # type: ignore[arg-type]
                "looseOnlyGroupBy",
                data.get("looseOnlyGroupBy", "category"),
                _VALID_LOOSE_ONLY_GROUP_BY,
            ),
            exclude_apple_apps=_require_bool(
                "excludeAppleApps", data.get("excludeAppleApps", False)
            ),
        )


class _FolderIdGenerator:
    def __init__(self, reserved_ids: set[str]) -> None:
        self._used = set(reserved_ids)
        self._counters: dict[str, int] = defaultdict(int)

    def take(self, display_name: str, preferred_id: str | None = None) -> str:
        if preferred_id and preferred_id not in self._used:
            self._used.add(preferred_id)
            return preferred_id
        slug = _SLUG_RE.sub("-", display_name.casefold()).strip("-") or "folder"
        while True:
            self._counters[slug] += 1
            candidate = f"tidy-{slug}-{self._counters[slug]}"
            if candidate not in self._used:
                self._used.add(candidate)
                return candidate


@dataclass(slots=True)
class _UnlockedSlot:
    index: int
    capacity: int
    reserved_widget_slots: int
    original_widget_page_index: int | None
    pinned_items: list[PageItem]


def _get_enrichment(
    app: AppItem, metadata: dict[str, AppEnrichment]
) -> AppEnrichment:
    if app.bundle_id:
        entry = metadata.get(app.bundle_id)
        if entry is not None:
            return entry
    entry = metadata.get(app.id)
    if entry is not None:
        return entry
    return AppEnrichment(
        category="Other",
        color=_NEUTRAL_COLOR,
        is_apple=bool(app.bundle_id and app.bundle_id.startswith("com.apple.")),
    )


def _name_sort_key(app: AppItem) -> tuple[str, str, str]:
    return (app.display_name.casefold(), app.display_name, app.id)


def _color_sort_key(
    app: AppItem, metadata: dict[str, AppEnrichment]
) -> tuple[tuple[int, float, float], str, str, str]:
    color = _get_enrichment(app, metadata).color
    return (color.rainbow_sort_key, app.display_name.casefold(), app.display_name, app.id)


def _sort_apps(
    apps: list[AppItem],
    sort_mode: SortInsideFolder,
    metadata: dict[str, AppEnrichment],
) -> list[AppItem]:
    if sort_mode == "color":
        return sorted(apps, key=lambda app: _color_sort_key(app, metadata))
    return sorted(apps, key=_name_sort_key)


def _is_apple_app(app: AppItem, metadata: dict[str, AppEnrichment]) -> bool:
    return _get_enrichment(app, metadata).is_apple


def _is_pinned_apple_dock_item(
    item: PageItem, metadata: dict[str, AppEnrichment]
) -> bool:
    if isinstance(item, AppItem):
        return _is_apple_app(item, metadata)
    return bool(item.apps) and all(_is_apple_app(a, metadata) for a in item.apps)


def _sort_dock(
    dock: list[PageItem],
    mode: TidyMode,
    metadata: dict[str, AppEnrichment],
    *,
    exclude_apple_apps: bool = False,
) -> list[PageItem]:
    use_color = mode in ("color_folders", "color_rainbow")

    def _dock_key(item: PageItem) -> Any:
        if isinstance(item, AppItem):
            if use_color:
                return (0, _color_sort_key(item, metadata))
            return (0, _name_sort_key(item))
        return (1, (item.display_name.casefold(), item.display_name, item.id))

    if not exclude_apple_apps:
        return sorted(dock, key=_dock_key)

    pinned_indices: dict[int, PageItem] = {}
    movable: list[PageItem] = []
    for idx, item in enumerate(dock):
        if _is_pinned_apple_dock_item(item, metadata):
            pinned_indices[idx] = item
        else:
            movable.append(item)

    sorted_movable = sorted(movable, key=_dock_key)
    result: list[PageItem] = []
    movable_iter = iter(sorted_movable)
    for idx in range(len(dock)):
        if idx in pinned_indices:
            result.append(pinned_indices[idx])
        else:
            result.append(next(movable_iter))
    return result


def _flatten_apps(items: list[PageItem]) -> list[AppItem]:
    apps: list[AppItem] = []
    for item in items:
        if isinstance(item, FolderItem):
            apps.extend(item.apps)
        else:
            apps.append(item)
    return apps


def _category_key(app: AppItem, metadata: dict[str, AppEnrichment]) -> str:
    return _get_enrichment(app, metadata).category.strip() or "Other"


def _color_bucket_key(
    app: AppItem, metadata: dict[str, AppEnrichment], keep_multicolor: bool
) -> str:
    color = _get_enrichment(app, metadata).color
    if not keep_multicolor and color.bucket == "Multicolor":
        bucket = color.primary_hue_bucket
    else:
        bucket = color.bucket
    return bucket if bucket in _COLOR_BUCKET_INDEX else "White & Light"


def _letter_bucket(display_name: str) -> str:
    stripped = display_name.lstrip()
    if not stripped:
        return "#"
    normalized = unicodedata.normalize("NFKD", stripped[0])
    ascii_head = next((ch for ch in normalized if not unicodedata.combining(ch)), "")
    upper = ascii_head.upper()
    if "A" <= upper <= "F":
        return "A–F"
    if "G" <= upper <= "M":
        return "G–M"
    if "N" <= upper <= "S":
        return "N–S"
    if "T" <= upper <= "Z":
        return "T–Z"
    return "#"


def _split_folder(
    base_name: str,
    apps: list[AppItem],
    max_apps: int,
    id_gen: _FolderIdGenerator,
    preferred_first_id: str | None = None,
) -> list[FolderItem]:
    if len(apps) <= max_apps:
        return [
            FolderItem(
                id=id_gen.take(base_name, preferred_first_id),
                display_name=base_name,
                apps=apps,
            )
        ]
    folders: list[FolderItem] = []
    for chunk_num, offset in enumerate(range(0, len(apps), max_apps), start=1):
        name = f"{base_name} {chunk_num}"
        folders.append(
            FolderItem(
                id=id_gen.take(name),
                display_name=name,
                apps=apps[offset : offset + max_apps],
            )
        )
    return folders


def _category_sort_key(name: str) -> tuple[int, str, str]:
    is_other = 1 if name.casefold() == "other" else 0
    return (is_other, name.casefold(), name)


def _group_by_category(
    apps: list[AppItem],
    metadata: dict[str, AppEnrichment],
    options: TidyOptions,
    max_apps: int,
    id_gen: _FolderIdGenerator,
) -> list[PageItem]:
    groups: dict[str, list[AppItem]] = defaultdict(list)
    display_names: dict[str, str] = {}
    for app in apps:
        raw_name = _category_key(app, metadata)
        norm_key = raw_name.casefold()
        groups[norm_key].append(app)
        if norm_key == "other":
            display_names[norm_key] = "Other"
        else:
            display_names.setdefault(norm_key, raw_name)

    folder_groups: dict[str, list[AppItem]] = {}
    other_apps: list[AppItem] = []
    loose_apps: list[AppItem] = []

    for norm_key in sorted(groups.keys(), key=lambda key: _category_sort_key(display_names[key])):
        members = groups[norm_key]
        if len(members) >= options.min_folder_size:
            folder_groups[norm_key] = list(members)
        elif options.singleton_behavior == "other_folder":
            other_apps.extend(members)
        else:
            loose_apps.extend(members)

    if other_apps:
        display_names.setdefault("other", "Other")
        folder_groups.setdefault("other", []).extend(other_apps)

    organized: list[PageItem] = []
    for norm_key in sorted(
        folder_groups.keys(), key=lambda key: _category_sort_key(display_names[key])
    ):
        sorted_members = _sort_apps(
            folder_groups[norm_key], options.sort_inside_folder, metadata
        )
        organized.extend(_split_folder(display_names[norm_key], sorted_members, max_apps, id_gen))

    if loose_apps:
        organized.extend(_sort_apps(loose_apps, options.sort_inside_folder, metadata))
    return organized


def _group_by_color_folders(
    apps: list[AppItem],
    metadata: dict[str, AppEnrichment],
    options: TidyOptions,
    max_apps: int,
    id_gen: _FolderIdGenerator,
) -> list[PageItem]:
    groups: dict[str, list[AppItem]] = defaultdict(list)
    for app in apps:
        bucket = _color_bucket_key(app, metadata, options.keep_multicolor_bucket)
        groups[bucket].append(app)

    organized: list[PageItem] = []
    for bucket in COLOR_BUCKETS:
        members = groups.get(bucket)
        if not members:
            continue
        sorted_members = _sort_apps(members, options.sort_inside_folder, metadata)
        organized.extend(_split_folder(bucket, sorted_members, max_apps, id_gen))
    return organized


def _plan_loose_only(
    unlocked_items: list[PageItem],
    metadata: dict[str, AppEnrichment],
    options: TidyOptions,
    max_apps: int,
    id_gen: _FolderIdGenerator,
) -> list[PageItem]:
    # Preserve existing unlocked folders (including all apps from multi-page folders).
    folders: list[tuple[FolderItem, bool]] = []
    folder_index_by_key: dict[str, int] = {}
    loose_apps: list[AppItem] = []

    for item in unlocked_items:
        if isinstance(item, FolderItem):
            norm_key = item.display_name.strip().casefold()
            if options.merge_duplicate_folders and norm_key in folder_index_by_key:
                idx = folder_index_by_key[norm_key]
                existing, _ = folders[idx]
                existing.apps.extend(item.apps)
                folders[idx] = (existing, True)
            else:
                new_idx = len(folders)
                folders.append((item, False))
                folder_index_by_key.setdefault(norm_key, new_idx)
        else:
            loose_apps.append(item)

    unmatched_loose: list[AppItem] = []
    for app in loose_apps:
        if options.loose_only_group_by == "color":
            target_name = _color_bucket_key(app, metadata, options.keep_multicolor_bucket)
        else:
            target_name = _category_key(app, metadata)
        norm_key = target_name.strip().casefold()
        if norm_key in folder_index_by_key:
            idx = folder_index_by_key[norm_key]
            existing, _ = folders[idx]
            existing.apps.append(app)
            folders[idx] = (existing, True)
        else:
            unmatched_loose.append(app)

    new_items: list[PageItem] = []
    if unmatched_loose:
        if options.loose_only_group_by == "color":
            new_items = _group_by_color_folders(
                unmatched_loose, metadata, options, max_apps, id_gen
            )
        else:
            planned_new = _group_by_category(
                unmatched_loose, metadata, options, max_apps, id_gen
            )
            existing_other_idx = folder_index_by_key.get("other")
            for item in planned_new:
                if (
                    existing_other_idx is not None
                    and options.singleton_behavior == "other_folder"
                    and isinstance(item, FolderItem)
                    and item.display_name.strip().casefold() == "other"
                ):
                    existing_other, _ = folders[existing_other_idx]
                    existing_other.apps.extend(item.apps)
                    folders[existing_other_idx] = (existing_other, True)
                else:
                    new_items.append(item)

    organized: list[PageItem] = []
    for folder, modified in folders:
        apps = (
            _sort_apps(folder.apps, options.sort_inside_folder, metadata)
            if modified
            else folder.apps
        )
        organized.extend(
            _split_folder(
                folder.display_name,
                apps,
                max_apps,
                id_gen,
                preferred_first_id=folder.id,
            )
        )
    organized.extend(new_items)
    return organized


def _build_organized_items(
    unlocked_items: list[PageItem],
    metadata: dict[str, AppEnrichment],
    options: TidyOptions,
    max_apps: int,
    id_gen: _FolderIdGenerator,
) -> list[PageItem]:
    if options.mode == "loose_only":
        return _plan_loose_only(unlocked_items, metadata, options, max_apps, id_gen)

    apps = _flatten_apps(unlocked_items)

    if options.mode == "category":
        return _group_by_category(apps, metadata, options, max_apps, id_gen)

    if options.mode == "color_folders":
        return _group_by_color_folders(apps, metadata, options, max_apps, id_gen)

    if options.mode == "color_rainbow":
        return _sort_apps(apps, "color", metadata)

    if options.mode == "alphabetical":
        sorted_apps = _sort_apps(apps, "az", metadata)
        if options.alphabetical_style == "flat":
            return list(sorted_apps)
        buckets: dict[str, list[AppItem]] = defaultdict(list)
        for app in sorted_apps:
            buckets[_letter_bucket(app.display_name)].append(app)
        organized: list[PageItem] = []
        for bucket in _LETTER_BUCKETS:
            members = buckets.get(bucket)
            if members:
                organized.extend(_split_folder(bucket, members, max_apps, id_gen))
        return organized

    if options.mode == "apple_vs_third_party":
        apple_apps = [app for app in apps if _get_enrichment(app, metadata).is_apple]
        third_party_apps = [app for app in apps if not _get_enrichment(app, metadata).is_apple]
        organized = []
        if apple_apps:
            sorted_apple = _sort_apps(apple_apps, options.sort_inside_folder, metadata)
            organized.extend(_split_folder("Apple", sorted_apple, max_apps, id_gen))
        if third_party_apps:
            if options.apple_third_party_mode == "category":
                organized.extend(
                    _group_by_category(third_party_apps, metadata, options, max_apps, id_gen)
                )
            else:
                organized.extend(_sort_apps(third_party_apps, "az", metadata))
        return organized

    raise ValueError(f"Unsupported Auto-Tidy mode: {options.mode!r}")


def _pack_pages(
    organized_items: list[PageItem],
    locked_pages: dict[int, PageModel],
    anchored_widget_pages: dict[int, PageModel],
    pinned_by_page: dict[int, list[PageItem]],
    slots_per_page: int,
    max_pages: int,
) -> list[PageModel]:
    max_fixed_index = max(
        [*locked_pages.keys(), *anchored_widget_pages.keys(), *pinned_by_page.keys()],
        default=0,
    )
    if max_fixed_index > max_pages:
        raise ValueError(
            f"Anchored/locked page index {max_fixed_index} exceeds maxPages ({max_pages})."
        )

    unlocked_slots: list[_UnlockedSlot] = []
    for idx in range(1, max_fixed_index + 1):
        if idx in locked_pages:
            continue
        pinned = list(pinned_by_page.get(idx, []))
        if idx in anchored_widget_pages:
            page = anchored_widget_pages[idx]
            page_cap = slots_per_page - page.reserved_widget_slots
            if len(pinned) > page_cap:
                raise ValueError(
                    f"Page {idx} has {len(pinned)} preserved Apple items exceeding "
                    f"available capacity ({page_cap})."
                )
            unlocked_slots.append(
                _UnlockedSlot(
                    index=idx,
                    capacity=page_cap - len(pinned),
                    reserved_widget_slots=page.reserved_widget_slots,
                    original_widget_page_index=page.original_widget_page_index,
                    pinned_items=pinned,
                )
            )
        else:
            if len(pinned) > slots_per_page:
                raise ValueError(
                    f"Page {idx} has {len(pinned)} preserved Apple items exceeding "
                    f"page capacity ({slots_per_page})."
                )
            unlocked_slots.append(
                _UnlockedSlot(
                    index=idx,
                    capacity=slots_per_page - len(pinned),
                    reserved_widget_slots=0,
                    original_widget_page_index=None,
                    pinned_items=pinned,
                )
            )

    total_fixed_range_capacity = sum(slot.capacity for slot in unlocked_slots)
    has_overflow = len(organized_items) > total_fixed_range_capacity
    must_fill: set[int] = {
        slot.index
        for slot in unlocked_slots
        if not slot.pinned_items and (slot.index < max_fixed_index or has_overflow)
    }

    for slot in unlocked_slots:
        if slot.index in must_fill and slot.capacity <= 0:
            raise ValueError(
                f"Cannot pack layout: unlocked page {slot.index} has zero available slots "
                f"(reservedWidgetSlots={slot.reserved_widget_slots}) before later pages. "
                "Lock this page or reduce its reserved widget slots."
            )

    if len(organized_items) < len(must_fill):
        raise ValueError(
            f"Cannot avoid an intermediate empty page before anchored/locked page "
            f"{max_fixed_index}: only {len(organized_items)} item(s) available for "
            f"{len(must_fill)} unlocked page(s). Reduce foldering or adjust page locks."
        )

    must_fill_after: dict[int, int] = {}
    remaining_required = 0
    for slot in reversed(unlocked_slots):
        must_fill_after[slot.index] = remaining_required
        if slot.index in must_fill:
            remaining_required += 1

    placed_unlocked: dict[int, PageModel] = {}
    cursor = 0
    total_items = len(organized_items)
    for slot in unlocked_slots:
        left = total_items - cursor
        if left == 0 or slot.capacity == 0:
            taken: list[PageItem] = []
        elif slot.index in must_fill:
            reserve = must_fill_after[slot.index]
            take = min(slot.capacity, left - reserve)
            taken = organized_items[cursor : cursor + take]
            cursor += take
        else:
            reserve = must_fill_after[slot.index]
            take = min(slot.capacity, max(0, left - reserve))
            taken = organized_items[cursor : cursor + take]
            cursor += take
        placed_unlocked[slot.index] = PageModel(
            index=slot.index,
            items=[*slot.pinned_items, *taken],
            reserved_widget_slots=slot.reserved_widget_slots,
            locked=False,
            original_widget_page_index=slot.original_widget_page_index,
        )

    output_pages: list[PageModel] = []
    for idx in range(1, max_fixed_index + 1):
        if idx in locked_pages:
            output_pages.append(locked_pages[idx])
        else:
            output_pages.append(placed_unlocked[idx])

    next_index = max_fixed_index + 1
    while cursor < total_items:
        chunk = organized_items[cursor : cursor + slots_per_page]
        cursor += len(chunk)
        output_pages.append(
            PageModel(
                index=next_index,
                items=chunk,
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            )
        )
        next_index += 1

    if len(output_pages) > max_pages:
        raise ValueError(
            f"Organized layout requires {len(output_pages)} pages, exceeding "
            f"maxPages ({max_pages}). Reduce loose apps or enable foldering."
        )

    return output_pages


def run_auto_tidy(
    layout: LayoutModel,
    metadata: dict[str, AppEnrichment],
    options: TidyOptions,
) -> LayoutModel:
    """Deterministically plan a tidied layout without mutating the input LayoutModel."""
    metrics = copy.deepcopy(layout.metrics)
    slots_per_page = metrics.cols * metrics.rows
    folder_page_cap = metrics.folder_cols * metrics.folder_rows
    folder_max_apps = folder_page_cap * metrics.folder_max_pages
    if slots_per_page <= 0:
        raise ValueError(f"Invalid home screen grid capacity: {slots_per_page}")
    if folder_max_apps <= 0:
        raise ValueError(f"Invalid folder capacity: {folder_max_apps}")

    dock_copy = copy.deepcopy(layout.dock)
    new_dock = (
        dock_copy
        if layout.dock_locked
        else _sort_dock(
            dock_copy,
            options.mode,
            metadata,
            exclude_apple_apps=options.exclude_apple_apps,
        )
    )

    locked_pages: dict[int, PageModel] = {}
    anchored_widget_pages: dict[int, PageModel] = {}
    pinned_by_page: dict[int, list[PageItem]] = {}
    unlocked_items: list[PageItem] = []
    reserved_folder_ids: set[str] = {
        item.id for item in new_dock if isinstance(item, FolderItem)
    }

    for raw_page in layout.pages:
        page = copy.deepcopy(raw_page)
        if page.locked:
            if page.index < 1:
                raise ValueError(f"Invalid locked page index: {page.index}")
            if page.index in locked_pages:
                raise ValueError(f"Duplicate locked page index: {page.index}")
            reserved_folder_ids.update(
                item.id for item in page.items if isinstance(item, FolderItem)
            )
            locked_pages[page.index] = page
            continue

        if options.exclude_apple_apps:
            page_pinned: list[PageItem] = []
            for item in page.items:
                if isinstance(item, AppItem):
                    if _is_apple_app(item, metadata):
                        page_pinned.append(item)
                    else:
                        unlocked_items.append(item)
                else:
                    apple_apps = [a for a in item.apps if _is_apple_app(a, metadata)]
                    third_party_apps = [a for a in item.apps if not _is_apple_app(a, metadata)]
                    if apple_apps:
                        reserved_folder_ids.add(item.id)
                        page_pinned.append(
                            FolderItem(
                                id=item.id,
                                display_name=item.display_name,
                                apps=apple_apps,
                            )
                        )
                        unlocked_items.extend(third_party_apps)
                    else:
                        unlocked_items.append(item)
            if page_pinned:
                if page.index < 1:
                    raise ValueError(f"Invalid unlocked page index: {page.index}")
                pinned_by_page[page.index] = page_pinned
        else:
            unlocked_items.extend(page.items)
        if page.reserved_widget_slots < 0 or page.reserved_widget_slots > slots_per_page:
            raise ValueError(
                f"Page {page.index} has invalid reservedWidgetSlots="
                f"{page.reserved_widget_slots} (must be 0..{slots_per_page})."
            )
        if page.reserved_widget_slots > 0 or page.original_widget_page_index is not None:
            if page.original_widget_page_index is None:
                raise ValueError(
                    f"Unlocked widget-bearing page {page.index} has "
                    f"reservedWidgetSlots={page.reserved_widget_slots} but is missing "
                    "originalWidgetPageIndex."
                )
            anchor_idx = page.original_widget_page_index
            if anchor_idx < 1:
                raise ValueError(
                    f"Invalid originalWidgetPageIndex={anchor_idx} on page {page.index}."
                )
            if anchor_idx in locked_pages or anchor_idx in anchored_widget_pages:
                raise ValueError(
                    f"Multiple pages claim anchored index {anchor_idx}."
                )
            anchored_widget_pages[anchor_idx] = page

    for anchor_idx in anchored_widget_pages:
        if anchor_idx in locked_pages:
            raise ValueError(
                f"Multiple pages claim anchored index {anchor_idx}."
            )

    id_gen = _FolderIdGenerator(reserved_folder_ids)
    organized_items = _build_organized_items(
        unlocked_items, metadata, options, folder_max_apps, id_gen
    )
    output_pages = _pack_pages(
        organized_items,
        locked_pages,
        anchored_widget_pages,
        pinned_by_page,
        slots_per_page,
        metrics.max_pages,
    )

    result = LayoutModel(
        metrics=metrics,
        dock=new_dock,
        dock_locked=layout.dock_locked,
        pages=output_pages,
    )

    if Counter(all_item_ids(result)) != Counter(all_item_ids(layout)):
        raise RuntimeError("Auto-Tidy invariant violated: input and output item sets differ.")

    return result
