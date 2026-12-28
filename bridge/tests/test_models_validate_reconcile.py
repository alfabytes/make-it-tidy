from datetime import datetime, timezone

import pytest

from make_it_tidy.models import (
    AppItem,
    DeviceMetrics,
    FolderItem,
    LayoutModel,
    PageModel,
    all_item_ids,
    parse_icon_state,
    serialize_icon_state,
)
from make_it_tidy.reconcile import ReconciliationDelta, reconcile_layout
from make_it_tidy.validate import validate_layout

METRICS_4X6 = DeviceMetrics(
    cols=4,
    rows=6,
    max_pages=15,
    dock_max=4,
    folder_cols=3,
    folder_rows=3,
    folder_max_pages=15,
)


def _make_raw_app(
    bundle_id: str,
    display_name: str | None = None,
    icon_mod_date: datetime | None = None,
    **extra: object,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "bundleIdentifier": bundle_id,
        "displayIdentifier": bundle_id,
        "displayName": display_name or bundle_id.split(".")[-1].title(),
        "bundleVersion": "1.2.3",
    }
    if icon_mod_date is not None:
        payload["iconModDate"] = icon_mod_date
    payload.update(extra)
    return payload


def _make_raw_web_clip(display_id: str, display_name: str, url: str) -> dict[str, object]:
    return {
        "displayIdentifier": display_id,
        "displayName": display_name,
        "webClipURL": url,
        "iconModDate": datetime(2026, 5, 1, 12, 30, 0, tzinfo=timezone.utc),
    }


def _make_sample_raw_state() -> list[list[dict[str, object]]]:
    mod_date = datetime(2026, 12, 1, 8, 15, 30, tzinfo=timezone.utc)
    dock = [
        _make_raw_app(f"com.dock.{i}", icon_mod_date=mod_date)
        for i in range(4)
    ]
    page1 = [
        _make_raw_app(
            "com.example.a",
            display_name="Example A",
            icon_mod_date=mod_date,
            customUnknownAppleKey="keep-me",
        ),
        *[_make_raw_app(f"com.p1.app{i}", icon_mod_date=mod_date) for i in range(15)],
    ]
    folder_sub1 = [_make_raw_app(f"com.folder.s1.{i}") for i in range(9)]
    folder_sub2 = [_make_raw_app(f"com.folder.s2.{i}") for i in range(5)]
    folder = {
        "listType": "folder",
        "displayName": "Tools",
        "iconLists": [folder_sub1, folder_sub2],
    }
    web_clip = _make_raw_web_clip("webclip-123", "My Site", "https://example.com")
    page2 = [folder, web_clip]
    page3 = [_make_raw_app(f"com.p3.app{i}") for i in range(10)]
    return [dock, page1, page2, page3]


def _make_app(app_id: str, display_name: str | None = None) -> AppItem:
    return AppItem(
        id=app_id,
        bundle_id=app_id,
        display_name=display_name or app_id,
        is_web_clip=False,
        icon_mod_date=None,
        raw_key=app_id,
    )


def test_parse_infers_widget_slots_and_flattens_multipage_folder():
    # 4x6 metrics (24 slots). Page 1 has 16 items -> inferred reserved_widget_slots=8, locked=True, original_widget_page_index=1.
    # Page 2 has 1 folder with 2 sub-pages (9 + 5 = 14 apps) + 1 web clip (no bundleIdentifier, has webClipURL & displayIdentifier).
    # Final Page 3 has 10 items -> reserved_widget_slots=0, locked=False, original_widget_page_index=None.
    raw_state = _make_sample_raw_state()
    layout, registry = parse_icon_state(raw_state, METRICS_4X6)

    assert layout.dock_locked is True
    assert len(layout.dock) == 4
    assert [p.index for p in layout.pages] == [1, 2, 3]

    assert layout.pages[0].reserved_widget_slots == 8
    assert layout.pages[0].locked is True
    assert layout.pages[0].original_widget_page_index == 1

    assert layout.pages[1].reserved_widget_slots == 22
    assert layout.pages[1].locked is True
    assert layout.pages[1].original_widget_page_index == 2

    folder = layout.pages[1].items[0]
    assert isinstance(folder, FolderItem)
    assert folder.id == "folder-p2-0"
    assert folder.apps and len(folder.apps) == 14

    web_clip = layout.pages[1].items[1]
    assert isinstance(web_clip, AppItem)
    assert web_clip.is_web_clip is True
    assert web_clip.bundle_id is None
    assert web_clip.id == "webclip-123"
    assert web_clip.raw_key == "webclip-123"
    assert web_clip.icon_mod_date == "2026-05-01T12:30:00+00:00"

    assert layout.pages[2].reserved_widget_slots == 0
    assert layout.pages[2].locked is False
    assert layout.pages[2].original_widget_page_index is None

    assert "customUnknownAppleKey" in registry["com.example.a"]
    assert isinstance(registry["com.example.a"]["iconModDate"], datetime)
    assert isinstance(registry["webclip-123"]["iconModDate"], datetime)
    assert layout.pages[0].items[0].icon_mod_date == "2026-12-01T08:15:30+00:00"


def test_serialize_preserves_verbatim_dicts_and_rechunks_folders():
    raw_state = _make_sample_raw_state()
    layout, registry = parse_icon_state(raw_state, METRICS_4X6)

    # Mutate original raw_state to prove registry took a deep copy
    raw_state[1][0]["customUnknownAppleKey"] = "mutated"

    out = serialize_icon_state(layout, registry)
    assert out[2][0]["listType"] == "folder"
    assert out[2][0]["displayName"] == "Tools"
    assert [len(sub) for sub in out[2][0]["iconLists"]] == [9, 5]
    assert out[1][0]["customUnknownAppleKey"] == "keep-me"
    assert out[1][0]["iconModDate"] == datetime(2026, 12, 1, 8, 15, 30, tzinfo=timezone.utc)
    assert out[2][1]["webClipURL"] == "https://example.com"
    assert isinstance(out[2][1]["iconModDate"], datetime)


def test_serialize_strips_trailing_empty_pages_and_errors_on_missing_registry_key():
    raw_state = _make_sample_raw_state()
    layout, registry = parse_icon_state(raw_state, METRICS_4X6)
    layout.pages.append(
        PageModel(index=4, items=[], reserved_widget_slots=0, locked=False, original_widget_page_index=None)
    )

    out = serialize_icon_state(layout, registry)
    assert len(out) == 4  # dock + 3 non-empty pages

    # Missing raw_key must never synthesize a minimal app dict
    del registry["com.p3.app0"]
    with pytest.raises(KeyError, match="com.p3.app0"):
        serialize_icon_state(layout, registry)


def test_layout_json_roundtrip_uses_camelcase_and_type_discriminator():
    raw_state = _make_sample_raw_state()
    layout, _ = parse_icon_state(raw_state, METRICS_4X6)

    data = layout.to_dict()
    assert set(data.keys()) == {"metrics", "dock", "dockLocked", "pages"}
    assert set(data["metrics"].keys()) == {
        "cols",
        "rows",
        "maxPages",
        "dockMax",
        "folderCols",
        "folderRows",
        "folderMaxPages",
    }
    assert set(data["pages"][0].keys()) == {
        "index",
        "items",
        "reservedWidgetSlots",
        "locked",
        "originalWidgetPageIndex",
    }
    assert data["pages"][0]["items"][0]["type"] == "app"
    assert set(data["pages"][0]["items"][0].keys()) == {
        "type",
        "id",
        "bundleId",
        "displayName",
        "isWebClip",
        "iconModDate",
        "rawKey",
    }
    assert data["pages"][1]["items"][0]["type"] == "folder"
    assert set(data["pages"][1]["items"][0].keys()) == {
        "type",
        "id",
        "displayName",
        "apps",
    }
    assert data["pages"][1]["items"][0]["apps"][0]["type"] == "app"

    roundtripped = LayoutModel.from_dict(data)
    assert roundtripped == layout


def test_all_item_ids_flattens_dock_pages_and_folders():
    raw_state = _make_sample_raw_state()
    layout, _ = parse_icon_state(raw_state, METRICS_4X6)

    ids = all_item_ids(layout)
    # 4 dock + 16 page1 + (14 folder + 1 webclip) page2 + 10 page3 = 45
    assert len(ids) == 45
    assert "com.dock.0" in ids
    assert "com.folder.s2.4" in ids
    assert "webclip-123" in ids


def test_validate_accepts_valid_layout_strips_trailing_empty_and_warns_app_library():
    layout = LayoutModel(
        metrics=METRICS_4X6,
        dock=[_make_app("com.d1")],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.a.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
            PageModel(
                index=2,
                items=[_make_app("com.b.1")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=3,
                items=[],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
        ],
    )
    expected = all_item_ids(layout)
    result = validate_layout(layout, expected, app_library_only_ids=["com.hidden.app"])
    assert result.ok is True
    assert result.errors == []
    assert len(result.warnings) == 1
    assert "com.hidden.app" in result.warnings[0]


def test_validate_enforces_widget_budget_index_pinning_empty_pages_and_counts():
    # Over widget budget: 17 items with 8 reserved slots (capacity 16)
    over_budget = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.a.{i}") for i in range(17)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            )
        ],
    )
    assert validate_layout(over_budget, all_item_ids(over_budget)).ok is False

    # Widget page moved from index 1 to 2 (both index attribute mismatch and position shift)
    moved_widget = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app("com.other")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=2,
                items=[_make_app("com.widget.neighbor")],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
        ],
    )
    assert validate_layout(moved_widget, all_item_ids(moved_widget)).ok is False

    shifted_widget = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app("com.other")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=1,
                items=[_make_app("com.widget.neighbor")],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
        ],
    )
    assert validate_layout(shifted_widget, all_item_ids(shifted_widget)).ok is False

    # Intermediate empty [] page before non-empty page is rejected
    mid_empty = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(index=1, items=[], reserved_widget_slots=0, locked=False, original_widget_page_index=None),
            PageModel(index=2, items=[_make_app("com.a")], reserved_widget_slots=0, locked=False, original_widget_page_index=None),
        ],
    )
    assert validate_layout(mid_empty, all_item_ids(mid_empty)).ok is False

    # Pre-existing locked full-page widget-only page (reserved_widget_slots == cols * rows) is allowed
    widget_only_mid = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(index=1, items=[], reserved_widget_slots=24, locked=True, original_widget_page_index=1),
            PageModel(index=2, items=[_make_app("com.a")], reserved_widget_slots=0, locked=False, original_widget_page_index=None),
        ],
    )
    assert validate_layout(widget_only_mid, all_item_ids(widget_only_mid)).ok is True

    # Dropped item ID rejected
    single_page = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[PageModel(index=1, items=[_make_app("com.a")], reserved_widget_slots=0, locked=False, original_widget_page_index=None)],
    )
    assert validate_layout(single_page, ["com.a", "com.missing"]).ok is False

    # Duplicated item ID rejected
    dup_page = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app("com.a"), _make_app("com.a")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            )
        ],
    )
    assert validate_layout(dup_page, ["com.a"]).ok is False

    # Dock > 4 rejected
    big_dock = LayoutModel(
        metrics=METRICS_4X6,
        dock=[_make_app(f"com.d.{i}") for i in range(5)],
        dock_locked=True,
        pages=[],
    )
    assert validate_layout(big_dock, all_item_ids(big_dock)).ok is False

    # Pages > 15 rejected
    too_many_pages = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=i + 1,
                items=[_make_app(f"com.p.{i}")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            )
            for i in range(16)
        ],
    )
    assert validate_layout(too_many_pages, all_item_ids(too_many_pages)).ok is False

    # Folder exceeding folder_max_pages (15 * 9 = 135 apps) rejected
    huge_folder = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[
                    FolderItem(
                        id="folder-p1-0",
                        display_name="Huge",
                        apps=[_make_app(f"com.f.{i}") for i in range(136)],
                    )
                ],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            )
        ],
    )
    assert validate_layout(huge_folder, all_item_ids(huge_folder)).ok is False


def test_reconcile_drops_uninstalled_and_appends_new_live_apps():
    # Target backup has uninstalled 'com.old.app' inside a single-app folder (emptying it)
    # and 'com.old.two' inside a two-app folder (leaving 1 app), plus misses 'com.new.app' from live phone.
    target = LayoutModel(
        metrics=METRICS_4X6,
        dock=[_make_app("com.dock.1")],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.p1.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
            PageModel(
                index=2,
                items=[
                    FolderItem(id="folder-p2-0", display_name="EmptyMe", apps=[_make_app("com.old.app")]),
                    FolderItem(
                        id="folder-p2-1",
                        display_name="KeepOne",
                        apps=[_make_app("com.old.two"), _make_app("com.keep.app")],
                    ),
                    *[_make_app(f"com.p2.{i}") for i in range(22)],
                ],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
        ],
    )
    live = LayoutModel(
        metrics=METRICS_4X6,
        dock=[_make_app("com.dock.1")],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.p1.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
            PageModel(
                index=2,
                items=[
                    _make_app("com.keep.app"),
                    _make_app("com.new.app"),
                    *[_make_app(f"com.p2.{i}") for i in range(22)],
                ],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
        ],
    )

    reconciled, delta = reconcile_layout(target, live)
    assert isinstance(delta, ReconciliationDelta)
    assert delta.dropped_ids == ["com.old.app", "com.old.two"]
    assert delta.added_ids == ["com.new.app"]

    # EmptyMe folder dissolved; KeepOne retains only com.keep.app; com.new.app appended to unlocked page 2
    p2_items = reconciled.pages[1].items
    folder_names = [item.display_name for item in p2_items if isinstance(item, FolderItem)]
    assert folder_names == ["KeepOne"]
    keep_folder = next(item for item in p2_items if isinstance(item, FolderItem))
    assert [a.id for a in keep_folder.apps] == ["com.keep.app"]
    assert p2_items[-1].id == "com.new.app"
    assert reconciled.pages[0].original_widget_page_index == 1
    assert validate_layout(reconciled, all_item_ids(live)).ok is True


def test_reconcile_creates_trailing_page_when_all_unlocked_pages_are_full():
    target = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.p1.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
            PageModel(
                index=2,
                items=[_make_app(f"com.p2.{i}") for i in range(24)],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
        ],
    )
    live = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.p1.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
            PageModel(
                index=2,
                items=[_make_app(f"com.p2.{i}") for i in range(24)],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=3,
                items=[_make_app("com.brand.new")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
        ],
    )

    reconciled, delta = reconcile_layout(target, live)
    assert delta.dropped_ids == []
    assert delta.added_ids == ["com.brand.new"]
    assert len(reconciled.pages) == 3
    assert reconciled.pages[2].index == 3
    assert [item.id for item in reconciled.pages[2].items] == ["com.brand.new"]
    assert delta.to_dict() == {"droppedIds": [], "addedIds": ["com.brand.new"]}
    assert validate_layout(reconciled, all_item_ids(live)).ok is True


def test_validate_rejects_widget_page_without_original_widget_page_index():
    unpinned_widget_page = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app(f"com.w.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=None,
            )
        ],
    )
    result = validate_layout(unpinned_widget_page, all_item_ids(unpinned_widget_page))
    assert result.ok is False
    assert any("originalWidgetPageIndex" in err for err in result.errors)


def test_reconcile_fills_emptied_pre_widget_unlocked_page_with_added_app():
    target = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app("com.old.only")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=2,
                items=[_make_app(f"com.w.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=2,
            ),
        ],
    )
    live = LayoutModel(
        metrics=METRICS_4X6,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=[_make_app("com.brand.new")],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=2,
                items=[_make_app(f"com.w.{i}") for i in range(16)],
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=2,
            ),
        ],
    )

    reconciled, delta = reconcile_layout(target, live)
    assert delta.dropped_ids == ["com.old.only"]
    assert delta.added_ids == ["com.brand.new"]
    assert [a.id for a in reconciled.pages[0].items] == ["com.brand.new"]
    assert reconciled.pages[1].index == 2
    assert reconciled.pages[1].original_widget_page_index == 2
    assert validate_layout(reconciled, all_item_ids(live)).ok is True
