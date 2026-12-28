from __future__ import annotations

import copy
from collections import Counter

import pytest

from make_it_tidy.colors import COLOR_BUCKETS, ColorInfo
from make_it_tidy.models import (
    AppItem,
    DeviceMetrics,
    FolderItem,
    LayoutModel,
    PageModel,
    all_item_ids,
)
from make_it_tidy.tidy import AppEnrichment, TidyOptions, run_auto_tidy
from make_it_tidy.validate import validate_layout


def _metrics(
    *,
    cols: int = 4,
    rows: int = 6,
    max_pages: int = 15,
    dock_max: int = 4,
    folder_cols: int = 3,
    folder_rows: int = 3,
    folder_max_pages: int = 15,
) -> DeviceMetrics:
    return DeviceMetrics(
        cols=cols,
        rows=rows,
        max_pages=max_pages,
        dock_max=dock_max,
        folder_cols=folder_cols,
        folder_rows=folder_rows,
        folder_max_pages=folder_max_pages,
    )


def _app(bundle_id: str, display_name: str | None = None) -> AppItem:
    return AppItem(
        id=bundle_id,
        bundle_id=bundle_id,
        display_name=display_name or bundle_id.split(".")[-1],
        is_web_clip=False,
        icon_mod_date=None,
        raw_key=bundle_id,
    )


def _web_clip(clip_id: str, display_name: str) -> AppItem:
    return AppItem(
        id=clip_id,
        bundle_id=None,
        display_name=display_name,
        is_web_clip=True,
        icon_mod_date=None,
        raw_key=clip_id,
    )


def _color(
    bucket: str,
    *,
    primary_hue_bucket: str | None = None,
    hue: float | None = None,
    lightness: float = 0.5,
    hex_color: str = "#3b82f6",
    is_multicolor: bool = False,
    rainbow_sort_key: tuple[int, float, float] | None = None,
) -> ColorInfo:
    if rainbow_sort_key is None:
        if bucket == "White & Light":
            rainbow_sort_key = (0, round(-lightness, 4), 0.0)
        elif bucket == "Black & Dark":
            rainbow_sort_key = (2, round(-lightness, 4), 0.0)
        else:
            effective_hue = hue if hue is not None else 0.0
            sort_hue = effective_hue - 360.0 if effective_hue >= 350.0 else effective_hue
            rainbow_sort_key = (1, round(sort_hue, 2), round(-lightness, 4))
    return ColorInfo(
        bucket=bucket,
        primary_hue_bucket=primary_hue_bucket or bucket,
        hex_color=hex_color,
        hue=hue,
        lightness=lightness,
        is_multicolor=is_multicolor,
        rainbow_sort_key=rainbow_sort_key,
    )


def _enrich(
    category: str = "Utilities",
    color: ColorInfo | None = None,
    is_apple: bool = False,
) -> AppEnrichment:
    return AppEnrichment(
        category=category,
        color=color or _color("Blue", hue=215.0),
        is_apple=is_apple,
    )


def test_category_mode_merges_duplicate_folders_respects_page1_lock_and_min_folder_size():
    dock_apps = [
        _app("com.apple.mobilephone", "Phone"),
        _app("com.apple.MobileSMS", "Messages"),
        _app("com.apple.mobilesafari", "Safari"),
        _app("com.apple.camera", "Camera"),
    ]
    page1_items = [_app(f"com.lock.app{i}", f"Locked {i}") for i in range(16)]
    ent1 = FolderItem("f-ent-1", "Entertainment", [_app("com.ent.z", "Zebra TV"), _app("com.ent.a", "Alpha Stream")])
    ent2 = FolderItem("f-ent-2", "Entertainment", [_app("com.ent.m", "Movie Box")])
    ent3 = FolderItem("f-ent-3", "entertainment", [_app("com.ent.c", "Cinema")])
    loose_prod1 = _app("com.prod.1", "Notion")
    loose_prod2 = _app("com.prod.2", "Linear")
    singleton_travel = _app("com.travel.1", "Flighty")

    layout = LayoutModel(
        metrics=_metrics(),
        dock=dock_apps,
        dock_locked=True,
        pages=[
            PageModel(
                index=1,
                items=page1_items,
                reserved_widget_slots=8,
                locked=True,
                original_widget_page_index=1,
            ),
            PageModel(
                index=2,
                items=[ent1, loose_prod1],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=3,
                items=[ent2, loose_prod2],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
            PageModel(
                index=4,
                items=[ent3, singleton_travel],
                reserved_widget_slots=0,
                locked=False,
                original_widget_page_index=None,
            ),
        ],
    )
    orig_ids = all_item_ids(layout)
    metadata = {
        "com.ent.z": _enrich("Entertainment", _color("Red", hue=5.0)),
        "com.ent.a": _enrich("Entertainment", _color("Blue", hue=220.0)),
        "com.ent.m": _enrich("Entertainment", _color("Green", hue=120.0)),
        "com.ent.c": _enrich("Entertainment", _color("Purple", hue=280.0)),
        "com.prod.1": _enrich("Productivity"),
        "com.prod.2": _enrich("Productivity"),
        "com.travel.1": _enrich("Travel"),
    }

    out_loose = run_auto_tidy(
        layout,
        metadata,
        TidyOptions(mode="category", min_folder_size=2, singleton_behavior="loose"),
    )
    assert out_loose.dock == dock_apps
    assert out_loose.pages[0] == layout.pages[0]
    assert validate_layout(out_loose, orig_ids).ok is True

    unlocked_items = [item for page in out_loose.pages[1:] for item in page.items]
    folders = [item for item in unlocked_items if isinstance(item, FolderItem)]
    loose_apps = [item for item in unlocked_items if isinstance(item, AppItem)]
    assert [f.display_name for f in folders] == ["Entertainment", "Productivity"]
    assert [a.display_name for a in folders[0].apps] == [
        "Alpha Stream",
        "Cinema",
        "Movie Box",
        "Zebra TV",
    ]
    assert [a.display_name for a in folders[1].apps] == ["Linear", "Notion"]
    assert [a.id for a in loose_apps] == ["com.travel.1"]

    # singleton_behavior="other_folder" puts singleton Travel into "Other" at the end
    out_other = run_auto_tidy(
        layout,
        metadata,
        TidyOptions(
            mode="category",
            min_folder_size=2,
            singleton_behavior="other_folder",
            sort_inside_folder="color",
        ),
    )
    assert validate_layout(out_other, orig_ids).ok is True
    unlocked_other = [item for page in out_other.pages[1:] for item in page.items]
    assert all(isinstance(item, FolderItem) for item in unlocked_other)
    assert [f.display_name for f in unlocked_other] == ["Entertainment", "Productivity", "Other"]
    # Entertainment sorted by rainbow_sort_key: Red (5), Green (120), Blue (220), Purple (280)
    assert [a.id for a in unlocked_other[0].apps] == [
        "com.ent.z",
        "com.ent.m",
        "com.ent.a",
        "com.ent.c",
    ]
    assert [a.id for a in unlocked_other[2].apps] == ["com.travel.1"]


def test_color_folders_and_color_rainbow_modes():
    items = [
        FolderItem(
            "f-mixed",
            "Mixed",
            [
                _app("com.c.dark", "Dark App"),
                _app("com.c.red", "Red App"),
            ],
        ),
        _app("com.c.white", "White App"),
        _app("com.c.multi", "Multi App"),
        _app("com.c.pink", "Pink App"),
    ]
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, items, 0, False, None)],
    )
    orig_ids = all_item_ids(layout)
    metadata = {
        "com.c.red": _enrich(color=_color("Red", hue=5.0, lightness=0.5)),
        "com.c.pink": _enrich(color=_color("Pink", hue=330.0, lightness=0.6)),
        "com.c.multi": _enrich(
            color=_color(
                "Multicolor",
                primary_hue_bucket="Pink",
                hue=335.0,
                lightness=0.5,
                is_multicolor=True,
            )
        ),
        "com.c.white": _enrich(color=_color("White & Light", hue=None, lightness=0.92)),
        "com.c.dark": _enrich(color=_color("Black & Dark", hue=None, lightness=0.15)),
    }

    out_folders = run_auto_tidy(
        layout,
        metadata,
        TidyOptions(mode="color_folders", keep_multicolor_bucket=True),
    )
    assert validate_layout(out_folders, orig_ids).ok is True
    folder_names = [f.display_name for f in out_folders.pages[0].items if isinstance(f, FolderItem)]
    assert folder_names == ["Red", "Pink", "Multicolor", "White & Light", "Black & Dark"]
    assert all(
        COLOR_BUCKETS.index(folder_names[i]) < COLOR_BUCKETS.index(folder_names[i + 1])
        for i in range(len(folder_names) - 1)
    )

    # keep_multicolor_bucket=False routes multicolor app into primary_hue_bucket ("Pink")
    out_merged = run_auto_tidy(
        layout,
        metadata,
        TidyOptions(mode="color_folders", keep_multicolor_bucket=False),
    )
    assert validate_layout(out_merged, orig_ids).ok is True
    merged_folders = [f for f in out_merged.pages[0].items if isinstance(f, FolderItem)]
    assert [f.display_name for f in merged_folders] == [
        "Red",
        "Pink",
        "White & Light",
        "Black & Dark",
    ]
    pink_folder = next(f for f in merged_folders if f.display_name == "Pink")
    assert sorted(a.id for a in pink_folder.apps) == ["com.c.multi", "com.c.pink"]

    # color_rainbow flattens unlocked folders into continuous rainbow_sort_key order
    out_rainbow = run_auto_tidy(
        layout,
        metadata,
        TidyOptions(mode="color_rainbow"),
    )
    assert validate_layout(out_rainbow, orig_ids).ok is True
    rainbow_items = [item for page in out_rainbow.pages for item in page.items]
    assert all(isinstance(item, AppItem) for item in rainbow_items)
    # White & Light (0, -0.92), Red (1, 5), Pink (1, 330), Multi (1, 335), Black & Dark (2, -0.15)
    assert [item.id for item in rainbow_items] == [
        "com.c.white",
        "com.c.red",
        "com.c.pink",
        "com.c.multi",
        "com.c.dark",
    ]


def test_unlocked_dock_sorts_in_place_never_empties_or_inserts_folders():
    dock_apps = [
        _app("com.d.z", "Zebra"),
        _app("com.d.b", "Bravo"),
        _app("com.d.d", "Delta"),
        _app("com.d.a", "Alpha"),
    ]
    page_apps = [_app("com.p.1", "One"), _app("com.p.2", "Two")]
    layout = LayoutModel(
        metrics=_metrics(),
        dock=dock_apps,
        dock_locked=False,
        pages=[PageModel(1, page_apps, 0, False, None)],
    )
    orig_ids = all_item_ids(layout)
    metadata = {
        "com.d.z": _enrich("Social", _color("Red", hue=2.0)),
        "com.d.b": _enrich("Social", _color("Black & Dark", lightness=0.1)),
        "com.d.d": _enrich("Social", _color("White & Light", lightness=0.95)),
        "com.d.a": _enrich("Social", _color("Blue", hue=210.0)),
        "com.p.1": _enrich("Social", _color("Green", hue=120.0)),
        "com.p.2": _enrich("Social", _color("Green", hue=125.0)),
    }

    out_cat = run_auto_tidy(layout, metadata, TidyOptions(mode="category"))
    assert validate_layout(out_cat, orig_ids).ok is True
    assert all(isinstance(item, AppItem) for item in out_cat.dock)
    assert [a.id for a in out_cat.dock] == ["com.d.a", "com.d.b", "com.d.d", "com.d.z"]

    out_rainbow = run_auto_tidy(layout, metadata, TidyOptions(mode="color_rainbow"))
    assert validate_layout(out_rainbow, orig_ids).ok is True
    assert all(isinstance(item, AppItem) for item in out_rainbow.dock)
    # White & Light (Delta), Red (Zebra), Blue (Alpha), Black & Dark (Bravo)
    assert [a.id for a in out_rainbow.dock] == ["com.d.d", "com.d.z", "com.d.a", "com.d.b"]


def test_widget_page_at_index_2_stays_anchored_when_page_1_unlocked_and_shrinks():
    page1_apps = [_app(f"com.cat{i // 8}.app{i}", f"App {i}") for i in range(24)]
    page2_apps = [_app(f"com.lock.w{i}", f"WidgetApp {i}") for i in range(16)]
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, page1_apps, 0, False, None),
            PageModel(2, page2_apps, 8, True, 2),
        ],
    )
    orig_ids = all_item_ids(layout)
    metadata = {
        f"com.cat{i // 8}.app{i}": _enrich(category=f"Cat{i // 8}")
        for i in range(24)
    }

    out = run_auto_tidy(layout, metadata, TidyOptions(mode="category"))
    assert validate_layout(out, orig_ids).ok is True
    assert len(out.pages) == 2
    assert out.pages[0].index == 1
    assert [f.display_name for f in out.pages[0].items if isinstance(f, FolderItem)] == [
        "Cat0",
        "Cat1",
        "Cat2",
    ]
    assert out.pages[1].index == 2
    assert out.pages[1].original_widget_page_index == 2
    assert out.pages[1].reserved_widget_slots == 8
    assert out.pages[1].locked is True
    assert out.pages[1].items == page2_apps

    # Also test when Page 2 widget page is UNLOCKED: it stays anchored at index 2.
    layout_unlocked_widget = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, page1_apps, 0, False, None),
            PageModel(2, page2_apps, 8, False, 2),
        ],
    )
    out2 = run_auto_tidy(layout_unlocked_widget, metadata, TidyOptions(mode="category"))
    assert validate_layout(out2, orig_ids).ok is True
    assert len(out2.pages) == 2
    assert out2.pages[1].index == 2
    assert out2.pages[1].original_widget_page_index == 2
    assert out2.pages[1].reserved_widget_slots == 8
    assert len(out2.pages[1].items) <= 16


def test_alphabetical_apple_vs_third_party_and_loose_only_modes():
    apps = [
        _app("com.apple.mobilemail", "Mail"),
        _app("com.apple.Maps", "Maps"),
        _app("com.third.zeta", "Zeta"),
        _app("com.third.alpha", "Alpha"),
        _app("com.third.gamma", "Gamma"),
        _app("com.third.nov", "Nova"),
    ]
    metadata = {
        "com.apple.mobilemail": _enrich("Productivity", is_apple=True),
        "com.apple.Maps": _enrich("Travel", is_apple=True),
        "com.third.zeta": _enrich("Games", is_apple=False),
        "com.third.alpha": _enrich("Games", is_apple=False),
        "com.third.gamma": _enrich("Finance", is_apple=False),
        "com.third.nov": _enrich("Finance", is_apple=False),
    }
    base_layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, apps, 0, False, None)],
    )
    orig_ids = all_item_ids(base_layout)

    # Alphabetical flat
    out_az_flat = run_auto_tidy(
        base_layout,
        metadata,
        TidyOptions(mode="alphabetical", alphabetical_style="flat"),
    )
    assert validate_layout(out_az_flat, orig_ids).ok is True
    assert [a.display_name for a in out_az_flat.pages[0].items] == [
        "Alpha",
        "Gamma",
        "Mail",
        "Maps",
        "Nova",
        "Zeta",
    ]

    # Alphabetical letter_folders (A–F, G–M, N–S, T–Z)
    out_az_folders = run_auto_tidy(
        base_layout,
        metadata,
        TidyOptions(mode="alphabetical", alphabetical_style="letter_folders"),
    )
    assert validate_layout(out_az_folders, orig_ids).ok is True
    az_folders = out_az_folders.pages[0].items
    assert [f.display_name for f in az_folders if isinstance(f, FolderItem)] == [
        "A–F",
        "G–M",
        "N–S",
        "T–Z",
    ]
    by_name = {f.display_name: [a.display_name for a in f.apps] for f in az_folders if isinstance(f, FolderItem)}
    assert by_name == {
        "A–F": ["Alpha"],
        "G–M": ["Gamma", "Mail", "Maps"],
        "N–S": ["Nova"],
        "T–Z": ["Zeta"],
    }

    # Apple vs Third-Party (category)
    out_apple_cat = run_auto_tidy(
        base_layout,
        metadata,
        TidyOptions(mode="apple_vs_third_party", apple_third_party_mode="category"),
    )
    assert validate_layout(out_apple_cat, orig_ids).ok is True
    apple_cat_folders = [f for f in out_apple_cat.pages[0].items if isinstance(f, FolderItem)]
    assert [f.display_name for f in apple_cat_folders] == ["Apple", "Finance", "Games"]
    assert sorted(a.id for a in apple_cat_folders[0].apps) == [
        "com.apple.Maps",
        "com.apple.mobilemail",
    ]

    # Apple vs Third-Party (az)
    out_apple_az = run_auto_tidy(
        base_layout,
        metadata,
        TidyOptions(mode="apple_vs_third_party", apple_third_party_mode="az"),
    )
    assert validate_layout(out_apple_az, orig_ids).ok is True
    assert isinstance(out_apple_az.pages[0].items[0], FolderItem)
    assert out_apple_az.pages[0].items[0].display_name == "Apple"
    assert [a.display_name for a in out_apple_az.pages[0].items[1:]] == [
        "Alpha",
        "Gamma",
        "Nova",
        "Zeta",
    ]

    # Loose Apps Only: keeps existing folders (incl. multi-page >9 apps), merges duplicates,
    # files loose apps into matching existing folder or new category folder.
    mp_games_1 = FolderItem(
        "f-games-1",
        "Games",
        [_app(f"com.g.a{i}", f"G{i:02d}") for i in range(11)],
    )
    mp_games_2 = FolderItem(
        "f-games-2",
        "games",
        [_app(f"com.g.b{i}", f"H{i:02d}") for i in range(3)],
    )
    existing_custom = FolderItem("f-custom", "MyStuff", [_app("com.custom.1", "KeepMe")])
    loose_game = _app("com.g.loose", "LooseGame")
    loose_fin_1 = _app("com.f.1", "Bank1")
    loose_fin_2 = _app("com.f.2", "Bank2")
    loose_layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, [mp_games_1, existing_custom, loose_game], 0, False, None),
            PageModel(2, [mp_games_2, loose_fin_1, loose_fin_2], 0, False, None),
        ],
    )
    loose_orig_ids = all_item_ids(loose_layout)
    loose_meta = {
        **{f"com.g.a{i}": _enrich("Games") for i in range(11)},
        **{f"com.g.b{i}": _enrich("Games") for i in range(3)},
        "com.g.loose": _enrich("Games"),
        "com.custom.1": _enrich("Utilities"),
        "com.f.1": _enrich("Finance"),
        "com.f.2": _enrich("Finance"),
    }

    out_loose_merged = run_auto_tidy(
        loose_layout,
        loose_meta,
        TidyOptions(mode="loose_only", merge_duplicate_folders=True, loose_only_group_by="category"),
    )
    assert validate_layout(out_loose_merged, loose_orig_ids).ok is True
    merged_items = out_loose_merged.pages[0].items
    assert [f.display_name for f in merged_items if isinstance(f, FolderItem)] == [
        "Games",
        "MyStuff",
        "Finance",
    ]
    assert len(merged_items[0].apps) == 15
    assert [a.id for a in merged_items[1].apps] == ["com.custom.1"]
    assert [a.id for a in merged_items[2].apps] == ["com.f.1", "com.f.2"]

    # With merge_duplicate_folders=False, both Games folders remain separate.
    out_loose_nomerge = run_auto_tidy(
        loose_layout,
        loose_meta,
        TidyOptions(mode="loose_only", merge_duplicate_folders=False, loose_only_group_by="category"),
    )
    assert validate_layout(out_loose_nomerge, loose_orig_ids).ok is True
    nomerge_folders = [f for f in out_loose_nomerge.pages[0].items if isinstance(f, FolderItem)]
    assert [f.display_name for f in nomerge_folders] == ["Games", "MyStuff", "games", "Finance"]
    assert len(nomerge_folders[0].apps) == 12
    assert len(nomerge_folders[2].apps) == 3
    assert [a.id for a in nomerge_folders[2].apps] == ["com.g.b0", "com.g.b1", "com.g.b2"]


def test_category_mode_merges_mixed_case_other_and_categories():
    # Case 1: "Other" (2) + "other" (1) + singleton "Travel" (1) with singleton_behavior="other_folder"
    # must collapse into a single "Other" folder of 4 apps.
    apps_case1 = [
        _app("com.other.1", "O1"),
        _app("com.other.2", "O2"),
        _app("com.other.3", "O3"),
        _app("com.travel.1", "Flighty"),
    ]
    layout1 = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, apps_case1, 0, False, None)],
    )
    meta1 = {
        "com.other.1": _enrich("Other"),
        "com.other.2": _enrich("Other"),
        "com.other.3": _enrich("other"),
        "com.travel.1": _enrich("Travel"),
    }
    ids1 = all_item_ids(layout1)
    out1 = run_auto_tidy(
        layout1,
        meta1,
        TidyOptions(mode="category", min_folder_size=2, singleton_behavior="other_folder"),
    )
    assert validate_layout(out1, ids1).ok is True
    assert len(out1.pages[0].items) == 1
    other_folder = out1.pages[0].items[0]
    assert isinstance(other_folder, FolderItem)
    assert other_folder.display_name == "Other"
    assert [a.id for a in other_folder.apps] == [
        "com.travel.1",
        "com.other.1",
        "com.other.2",
        "com.other.3",
    ]

    # Case 2: "Other" (1) + "other" (1) + "Games" (1) + "games" (1) with singleton_behavior="loose"
    # must form two 2-app folders ("Games", "Other") with zero loose apps.
    apps_case2 = [
        _app("com.o.1", "Alpha"),
        _app("com.o.2", "Beta"),
        _app("com.g.1", "Chess"),
        _app("com.g.2", "Checkers"),
    ]
    layout2 = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, apps_case2, 0, False, None)],
    )
    meta2 = {
        "com.o.1": _enrich("other"),
        "com.o.2": _enrich("Other"),
        "com.g.1": _enrich("Games"),
        "com.g.2": _enrich("games"),
    }
    ids2 = all_item_ids(layout2)
    out2 = run_auto_tidy(
        layout2,
        meta2,
        TidyOptions(mode="category", min_folder_size=2, singleton_behavior="loose"),
    )
    assert validate_layout(out2, ids2).ok is True
    folders2 = out2.pages[0].items
    assert all(isinstance(item, FolderItem) for item in folders2)
    assert [f.display_name for f in folders2] == ["Games", "Other"]
    assert [a.id for a in folders2[0].apps] == ["com.g.2", "com.g.1"]
    assert [a.id for a in folders2[1].apps] == ["com.o.1", "com.o.2"]


def test_loose_only_reuses_existing_other_folder_and_preserves_untouched_order():
    existing_other = FolderItem("f-other", "Other", [_app("com.o.z", "Zed"), _app("com.o.a", "Ace")])
    untouched = FolderItem(
        "f-fav",
        "Favorites",
        [_app("com.fav.z", "Zebra"), _app("com.fav.a", "Apple")],
    )
    singleton_loose = _app("com.travel.1", "Flighty")
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, [existing_other, untouched, singleton_loose], 0, False, None)],
    )
    orig_ids = all_item_ids(layout)
    meta = {
        "com.o.z": _enrich("Other"),
        "com.o.a": _enrich("Other"),
        "com.fav.z": _enrich("Utilities"),
        "com.fav.a": _enrich("Utilities"),
        "com.travel.1": _enrich("Travel"),
    }
    out = run_auto_tidy(
        layout,
        meta,
        TidyOptions(
            mode="loose_only",
            min_folder_size=2,
            singleton_behavior="other_folder",
            loose_only_group_by="category",
        ),
    )
    assert validate_layout(out, orig_ids).ok is True
    assert len(out.pages[0].items) == 2
    other_folder, fav_folder = out.pages[0].items
    assert isinstance(other_folder, FolderItem)
    assert other_folder.display_name == "Other"
    assert sorted(a.id for a in other_folder.apps) == ["com.o.a", "com.o.z", "com.travel.1"]
    assert isinstance(fav_folder, FolderItem)
    assert fav_folder.display_name == "Favorites"
    assert [a.display_name for a in fav_folder.apps] == ["Zebra", "Apple"]


def test_color_rainbow_spans_multiple_unlocked_pages():
    apps = [_app(f"com.c.{i:02d}", f"App {i:02d}") for i in range(30)]
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, apps[:24], 0, False, None),
            PageModel(2, apps[24:], 0, False, None),
        ],
    )
    orig_ids = all_item_ids(layout)
    # Reverse hue order across the 30 apps (from 300 down to 10).
    meta = {
        f"com.c.{i:02d}": _enrich(color=_color("Red", hue=300.0 - i * 10.0))
        for i in range(30)
    }
    out = run_auto_tidy(layout, meta, TidyOptions(mode="color_rainbow"))
    assert validate_layout(out, orig_ids).ok is True
    assert len(out.pages) == 2
    assert len(out.pages[0].items) == 24
    assert len(out.pages[1].items) == 6
    flat = [item.id for page in out.pages for item in page.items]
    assert flat == [f"com.c.{i:02d}" for i in range(29, -1, -1)]


def test_oversized_category_splits_into_numbered_folders():
    apps = [_app(f"com.game.{i:03d}", f"Game {i:03d}") for i in range(140)]
    pages = [
        PageModel(index=p + 1, items=apps[p * 24 : (p + 1) * 24], reserved_widget_slots=0, locked=False, original_widget_page_index=None)
        for p in range(6)
    ]
    layout = LayoutModel(metrics=_metrics(), dock=[], dock_locked=True, pages=pages)
    orig_ids = all_item_ids(layout)
    metadata = {app.id: _enrich("Games") for app in apps}

    out = run_auto_tidy(layout, metadata, TidyOptions(mode="category"))
    assert validate_layout(out, orig_ids).ok is True
    folders = [item for page in out.pages for item in page.items if isinstance(item, FolderItem)]
    assert [f.display_name for f in folders] == ["Games 1", "Games 2"]
    assert len(folders[0].apps) == 135
    assert len(folders[1].apps) == 5
    assert folders[0].id != folders[1].id


def test_wire_roundtrip_tidy_options_and_app_enrichment():
    raw_options = {
        "mode": "apple_vs_third_party",
        "minFolderSize": 3,
        "singletonBehavior": "other_folder",
        "sortInsideFolder": "color",
        "mergeDuplicateFolders": False,
        "keepMulticolorBucket": False,
        "alphabeticalStyle": "flat",
        "appleThirdPartyMode": "az",
        "looseOnlyGroupBy": "color",
        "excludeAppleApps": False,
    }
    opts = TidyOptions.from_dict(raw_options)
    assert opts.to_dict() == raw_options
    assert opts.mode == "apple_vs_third_party"
    assert opts.min_folder_size == 3

    default_opts = TidyOptions.from_dict({"mode": "category"})
    assert default_opts == TidyOptions(mode="category")

    raw_enrichment = {
        "category": "Finance",
        "color": _color("Green", hue=130.0).to_dict(),
        "isApple": True,
    }
    enrichment = AppEnrichment.from_dict(raw_enrichment)
    assert enrichment.to_dict() == raw_enrichment
    assert enrichment.is_apple is True

    with pytest.raises(ValueError, match="mode"):
        TidyOptions.from_dict({"mode": "not_a_mode"})
    with pytest.raises(ValueError, match="minFolderSize"):
        TidyOptions.from_dict({"mode": "category", "minFolderSize": 0})


def test_purity_does_not_mutate_input_layout():
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[_app("com.z", "Z"), _app("com.a", "A")],
        dock_locked=False,
        pages=[
            PageModel(
                1,
                [
                    FolderItem("f1", "Fun", [_app("com.2", "Two"), _app("com.1", "One")]),
                    _app("com.3", "Three"),
                ],
                0,
                False,
                None,
            )
        ],
    )
    snapshot = copy.deepcopy(layout.to_dict())
    metadata = {
        "com.1": _enrich("Games"),
        "com.2": _enrich("Games"),
        "com.3": _enrich("Games"),
    }

    out = run_auto_tidy(layout, metadata, TidyOptions(mode="category"))
    assert layout.to_dict() == snapshot
    assert out is not layout
    assert out.pages[0].items[0] is not layout.pages[0].items[0]


def test_web_clip_without_bundle_id_falls_back_safely():
    clip = _web_clip("webclip-1", "My Blog")
    app = _app("com.apple.Notes", "Notes")
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, [clip, app], 0, False, None)],
    )
    orig_ids = all_item_ids(layout)
    metadata = {
        "com.apple.Notes": _enrich("Productivity", _color("Yellow", hue=50.0), is_apple=True),
    }

    for mode in (
        "category",
        "color_folders",
        "color_rainbow",
        "alphabetical",
        "apple_vs_third_party",
        "loose_only",
    ):
        out = run_auto_tidy(
            layout,
            metadata,
            TidyOptions(mode=mode, singleton_behavior="other_folder"),
        )
        assert validate_layout(out, orig_ids).ok is True
        assert Counter(all_item_ids(out)) == Counter(orig_ids)

    out_apple = run_auto_tidy(layout, metadata, TidyOptions(mode="apple_vs_third_party"))
    apple_folder = next(f for f in out_apple.pages[0].items if isinstance(f, FolderItem) and f.display_name == "Apple")
    assert [a.id for a in apple_folder.apps] == ["com.apple.Notes"]


def test_unlocked_widget_page_overflow_and_intermediate_page_preservation():
    # Unlocked widget page at index 1 with capacity 8 overflows remaining 4 items to Page 2.
    apps_12 = [_app(f"com.app.{i:02d}", f"App {i:02d}") for i in range(12)]
    layout_overflow = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, apps_12, reserved_widget_slots=16, locked=False, original_widget_page_index=1)],
    )
    orig_ids = all_item_ids(layout_overflow)
    out_overflow = run_auto_tidy(layout_overflow, {}, TidyOptions(mode="alphabetical", alphabetical_style="flat"))
    assert validate_layout(out_overflow, orig_ids).ok is True
    assert len(out_overflow.pages) == 2
    assert len(out_overflow.pages[0].items) == 8
    assert out_overflow.pages[0].original_widget_page_index == 1
    assert out_overflow.pages[0].reserved_widget_slots == 16
    assert len(out_overflow.pages[1].items) == 4

    # Pages 1 & 2 unlocked, Page 3 locked: 2 folders must occupy Page 1 (1) and Page 2 (1)
    # rather than packing both onto Page 1 and leaving Page 2 empty before locked Page 3.
    layout_gap = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, [_app("com.a.1", "A1"), _app("com.a.2", "A2")], 0, False, None),
            PageModel(2, [_app("com.b.1", "B1"), _app("com.b.2", "B2")], 0, False, None),
            PageModel(3, [_app("com.lock.1", "L1")], 23, True, 3),
        ],
    )
    gap_meta = {
        "com.a.1": _enrich("Alpha"),
        "com.a.2": _enrich("Alpha"),
        "com.b.1": _enrich("Beta"),
        "com.b.2": _enrich("Beta"),
    }
    gap_ids = all_item_ids(layout_gap)
    out_gap = run_auto_tidy(layout_gap, gap_meta, TidyOptions(mode="category"))
    assert validate_layout(out_gap, gap_ids).ok is True
    assert len(out_gap.pages[0].items) == 1
    assert len(out_gap.pages[1].items) == 1
    assert out_gap.pages[2].index == 3
    assert out_gap.pages[2].locked is True


def test_impossible_layouts_raise_descriptive_value_error():
    # Only 1 folder available across 2 unlocked pages preceding locked Page 3.
    layout_too_few = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, [_app("com.a.1", "A1")], 0, False, None),
            PageModel(2, [_app("com.a.2", "A2")], 0, False, None),
            PageModel(3, [_app("com.lock.1", "L1")], 0, True, None),
        ],
    )
    meta = {"com.a.1": _enrich("Alpha"), "com.a.2": _enrich("Alpha")}
    with pytest.raises(ValueError, match="empty page"):
        run_auto_tidy(layout_too_few, meta, TidyOptions(mode="category"))

    # Exceeds max_pages (2 pages max * 4 slots = 8, but 9 loose apps).
    layout_overflow = LayoutModel(
        metrics=_metrics(cols=2, rows=2, max_pages=2),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, [_app(f"com.x.{i}", f"X{i}") for i in range(4)], 0, False, None),
            PageModel(2, [_app(f"com.x.{i}", f"X{i}") for i in range(4, 8)], 0, False, None),
            PageModel(3, [_app("com.x.8", "X8")], 0, False, None),
        ],
    )
    with pytest.raises(ValueError, match="maxPages"):
        run_auto_tidy(layout_overflow, {}, TidyOptions(mode="alphabetical", alphabetical_style="flat"))

    # Missing original_widget_page_index on unlocked widget page.
    layout_missing_anchor = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[PageModel(1, [_app("com.a.1", "A1")], reserved_widget_slots=8, locked=False, original_widget_page_index=None)],
    )
    with pytest.raises(ValueError, match="originalWidgetPageIndex"):
        run_auto_tidy(layout_missing_anchor, {}, TidyOptions(mode="category"))

    # Unlocked intermediate page with 0 available slots (all reserved for widgets).
    layout_zero_cap = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, [], reserved_widget_slots=24, locked=False, original_widget_page_index=1),
            PageModel(2, [_app("com.a.1", "A1")], 0, False, None),
        ],
    )
    with pytest.raises(ValueError, match="zero available"):
        run_auto_tidy(layout_zero_cap, {}, TidyOptions(mode="category"))


def test_dynamic_device_metrics_not_hardcoded():
    metrics = _metrics(cols=5, rows=6, max_pages=10, dock_max=5, folder_cols=4, folder_rows=4, folder_max_pages=2)
    apps = [_app(f"com.big.{i:02d}", f"Big {i:02d}") for i in range(35)]
    layout = LayoutModel(
        metrics=metrics,
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, apps[:30], 0, False, None),
            PageModel(2, apps[30:], 0, False, None),
        ],
    )
    orig_ids = all_item_ids(layout)
    meta = {a.id: _enrich("Huge") for a in apps}

    out = run_auto_tidy(layout, meta, TidyOptions(mode="category"))
    assert validate_layout(out, orig_ids).ok is True
    folders = [f for f in out.pages[0].items if isinstance(f, FolderItem)]
    assert [f.display_name for f in folders] == ["Huge 1", "Huge 2"]
    assert len(folders[0].apps) == 32
    assert len(folders[1].apps) == 3


def test_loose_only_multipage_folder_merge_color_grouping_and_split():
    f1 = FolderItem("f-1", "Blue", [_app(f"com.b.{i}", f"B{i:02d}") for i in range(12)])
    f2 = FolderItem("f-2", "blue", [_app(f"com.b2.{i}", f"C{i:02d}") for i in range(10)])
    loose_blue = _app("com.b.loose", "BlueLoose")
    loose_red = _app("com.r.loose", "RedLoose")
    layout = LayoutModel(
        metrics=_metrics(),
        dock=[],
        dock_locked=True,
        pages=[
            PageModel(1, [f1, loose_blue], 0, False, None),
            PageModel(2, [f2, loose_red], 0, False, None),
        ],
    )
    orig_ids = all_item_ids(layout)
    meta = {
        **{f"com.b.{i}": _enrich(color=_color("Blue", hue=215.0)) for i in range(12)},
        **{f"com.b2.{i}": _enrich(color=_color("Blue", hue=220.0)) for i in range(10)},
        "com.b.loose": _enrich(color=_color("Blue", hue=225.0)),
        "com.r.loose": _enrich(color=_color("Red", hue=5.0)),
    }

    out = run_auto_tidy(
        layout,
        meta,
        TidyOptions(mode="loose_only", merge_duplicate_folders=True, loose_only_group_by="color"),
    )
    assert validate_layout(out, orig_ids).ok is True
    folders = [f for f in out.pages[0].items if isinstance(f, FolderItem)]
    assert [f.display_name for f in folders] == ["Blue", "Red"]
    assert len(folders[0].apps) == 23
    assert [a.id for a in folders[1].apps] == ["com.r.loose"]


def test_exclude_apple_apps_keeps_default_apps_and_apple_folders_pinned_in_place():
    # Mirrors user's real iPhone Page 2: Apple stock apps + Apple-only Utilities folder + mixed folder + third-party apps.
    apple_weather = _app("com.apple.weather", "Weather")
    apple_stocks = _app("com.apple.stocks", "Stocks")
    apple_folder = FolderItem(
        "f-apple-utils",
        "Utilities",
        [_app("com.apple.calculator", "Calculator"), _app("com.apple.compass", "Compass")],
    )
    mixed_folder = FolderItem(
        "f-mixed",
        "Mixed",
        [_app("com.apple.tips", "Tips"), _app("com.fin.a", "BankA")],
    )
    tp_fin_b = _app("com.fin.b", "BankB")
    tp_soc_a = _app("com.soc.a", "ChatA")
    tp_soc_b = _app("com.soc.b", "ChatB")

    dock_apple = _app("com.apple.mobilephone", "Phone")
    dock_tp_z = _app("com.tp.z", "Zeta")
    dock_tp_a = _app("com.tp.a", "Alpha")

    layout = LayoutModel(
        metrics=_metrics(),
        dock=[dock_tp_z, dock_apple, dock_tp_a],
        dock_locked=False,
        pages=[
            PageModel(1, [apple_weather, apple_stocks, apple_folder, mixed_folder, tp_fin_b], 0, False, None),
            PageModel(2, [tp_soc_a, tp_soc_b], 0, False, None),
        ],
    )
    orig_ids = all_item_ids(layout)
    meta = {
        "com.apple.weather": _enrich("Travel & Weather", is_apple=True),
        "com.apple.stocks": _enrich("Finance", is_apple=True),
        "com.apple.calculator": _enrich("Utilities", is_apple=True),
        "com.apple.compass": _enrich("Utilities", is_apple=True),
        "com.apple.tips": _enrich("Utilities", is_apple=True),
        "com.apple.mobilephone": _enrich("Social", is_apple=True),
        "com.fin.a": _enrich("Finance", is_apple=False),
        "com.fin.b": _enrich("Finance", is_apple=False),
        "com.soc.a": _enrich("Social", is_apple=False),
        "com.soc.b": _enrich("Social", is_apple=False),
        "com.tp.z": _enrich("Utilities", is_apple=False),
        "com.tp.a": _enrich("Utilities", is_apple=False),
    }

    opts = TidyOptions.from_dict({"mode": "category", "excludeAppleApps": True})
    assert opts.to_dict()["excludeAppleApps"] is True

    out = run_auto_tidy(layout, meta, opts)
    assert validate_layout(out, orig_ids).ok is True

    # Dock keeps Apple app pinned at index 1 while sorting non-Apple Dock apps around it.
    assert [x.id for x in out.dock] == ["com.tp.a", "com.apple.mobilephone", "com.tp.z"]

    # Page 1 keeps Weather, Stocks, Apple Utilities folder, and Apple-only remainder of Mixed untouched at top!
    p1_items = out.pages[0].items
    assert p1_items[0].id == "com.apple.weather"
    assert p1_items[1].id == "com.apple.stocks"
    assert isinstance(p1_items[2], FolderItem)
    assert p1_items[2].id == "f-apple-utils"
    assert [a.id for a in p1_items[2].apps] == ["com.apple.calculator", "com.apple.compass"]
    assert isinstance(p1_items[3], FolderItem)
    assert p1_items[3].id == "f-mixed"
    assert [a.id for a in p1_items[3].apps] == ["com.apple.tips"]

    # Third-party apps (BankA from Mixed + BankB + ChatA + ChatB) are cleanly foldered into Finance & Social!
    tidied_folders = [x for x in p1_items[4:] if isinstance(x, FolderItem)]
    assert [f.display_name for f in tidied_folders] == ["Finance", "Social"]
    assert [a.id for a in tidied_folders[0].apps] == ["com.fin.a", "com.fin.b"]
    assert [a.id for a in tidied_folders[1].apps] == ["com.soc.a", "com.soc.b"]
