from __future__ import annotations

from io import BytesIO
import json

from PIL import Image, ImageDraw
import pytest

from make_it_tidy.colors import (
    COLOR_BUCKETS,
    ColorInfo,
    apply_color_override,
    extract_clean_wallpaper,
    extract_icon_color,
)


def _encode_png(image: Image.Image) -> bytes:
    buf = BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def make_solid_png(rgb: tuple[int, int, int], size: int = 128) -> bytes:
    return _encode_png(Image.new("RGB", (size, size), rgb))


def make_padded_logo_png(
    bg: tuple[int, int, int],
    fg: tuple[int, int, int],
    fg_ratio: float = 0.25,
    size: int = 100,
) -> bytes:
    img = Image.new("RGB", (size, size), bg)
    draw = ImageDraw.Draw(img)
    # Interior crop leaves 80% of width/height (e.g. 10..90).
    # Compute square side relative to the 80% interior so fg covers fg_ratio of interior pixels.
    interior_side = int(round(size * 0.8))
    fg_side = max(1, int(round(interior_side * (fg_ratio**0.5))))
    start = (size - fg_side) // 2
    end = start + fg_side - 1
    draw.rectangle([start, start, end, end], fill=fg)
    return _encode_png(img)


def make_quadrant_png(colors: list[tuple[int, int, int]], size: int = 128) -> bytes:
    assert len(colors) == 4
    img = Image.new("RGB", (size, size))
    half = size // 2
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, half - 1, half - 1], fill=colors[0])
    draw.rectangle([half, 0, size - 1, half - 1], fill=colors[1])
    draw.rectangle([0, half, half - 1, size - 1], fill=colors[2])
    draw.rectangle([half, half, size - 1, size - 1], fill=colors[3])
    return _encode_png(img)


def make_mode_png(mode: str, size: int = 64) -> bytes:
    if mode == "P":
        base = Image.new("RGB", (size, size), (25, 115, 235))
        return _encode_png(base.convert("P"))
    if mode == "L":
        return _encode_png(Image.new("L", (size, size), 210))
    if mode == "LA":
        return _encode_png(Image.new("LA", (size, size), (40, 255)))
    if mode == "1":
        return _encode_png(Image.new("1", (size, size), 1))
    raise ValueError(f"Unsupported test mode: {mode}")


def make_transparent_png(size: int = 64) -> bytes:
    return _encode_png(Image.new("RGBA", (size, size), (0, 0, 0, 0)))


def test_solid_blue_icon_classified_blue():
    info = extract_icon_color(make_solid_png((20, 110, 240)))
    assert info.bucket == "Blue"
    assert info.is_multicolor is False


def test_white_background_with_red_logo_detects_red_accent():
    # 75% pure white background + 25% vivid red center square (like Gmail/YouTube) -> Red, not White & Light!
    info = extract_icon_color(make_padded_logo_png(bg=(255, 255, 255), fg=(235, 35, 35), fg_ratio=0.25))
    assert info.bucket == "Red"


def test_multicolor_quadrant_icon_tagged_multicolor_with_primary_hue():
    # 4 equal vivid quadrants (red, yellow, green, blue) like Google/Photos
    info = extract_icon_color(make_quadrant_png([(235, 40, 40), (245, 205, 25), (35, 195, 75), (30, 115, 240)]))
    assert info.is_multicolor is True
    assert info.bucket == "Multicolor"
    assert info.primary_hue_bucket in {"Red", "Yellow", "Green", "Blue"}


def test_achromatic_dark_and_light_and_rainbow_order():
    white = extract_icon_color(make_solid_png((242, 242, 245)))
    red = extract_icon_color(make_solid_png((230, 35, 35)))
    blue = extract_icon_color(make_solid_png((30, 100, 240)))
    black = extract_icon_color(make_solid_png((22, 22, 26)))
    assert white.bucket == "White & Light"
    assert black.bucket == "Black & Dark"
    assert white.rainbow_sort_key < red.rainbow_sort_key < blue.rainbow_sort_key < black.rainbow_sort_key


def test_handles_palette_grayscale_transparent_and_corrupt_pngs():
    # Review Focus #1: Mode "P", Mode "L", Mode "LA", fully transparent RGBA, empty bytes, corrupt bytes never crash.
    for payload in [make_mode_png("P"), make_mode_png("L"), make_mode_png("LA"), make_transparent_png(), b"", b"not-a-png", None]:
        info = extract_icon_color(payload)
        assert info.bucket in COLOR_BUCKETS
        assert info.hex_color.startswith("#") and len(info.hex_color) == 7


def test_apply_color_override_updates_bucket_and_rainbow_sort_key():
    red = extract_icon_color(make_solid_png((230, 35, 35)))
    overridden = apply_color_override(red, "Blue")
    assert overridden.bucket == "Blue"
    assert overridden.rainbow_sort_key > red.rainbow_sort_key


@pytest.mark.parametrize(
    ("rgb", "expected_bucket"),
    [
        ((235, 35, 35), "Red"),
        ((255, 0, 0), "Red"),
        ((235, 35, 50), "Red"),  # Wrap-around red (~355 deg)
        ((250, 135, 15), "Orange"),
        ((245, 205, 25), "Yellow"),
        ((35, 195, 75), "Green"),
        ((20, 185, 175), "Teal"),
        ((20, 110, 240), "Blue"),
        ((155, 65, 225), "Purple"),
        ((245, 55, 155), "Pink"),
    ],
)
def test_all_eight_chromatic_buckets_classified_accurately(
    rgb: tuple[int, int, int], expected_bucket: str
):
    info = extract_icon_color(make_solid_png(rgb))
    assert info.bucket == expected_bucket
    assert info.primary_hue_bucket == expected_bucket
    assert info.is_multicolor is False
    assert info.hue is not None and 0.0 <= info.hue < 360.0


def test_wraparound_red_sorts_before_orange_in_rainbow_order():
    wrap_red = extract_icon_color(make_solid_png((235, 35, 50)))  # ~355 deg
    orange = extract_icon_color(make_solid_png((250, 135, 15)))
    assert wrap_red.bucket == "Red"
    assert orange.bucket == "Orange"
    assert wrap_red.rainbow_sort_key < orange.rainbow_sort_key


def test_narrow_warm_gradient_is_not_tagged_multicolor():
    # Red, Orange, Yellow, Red-Orange: 3+ buckets but narrow hue spread (< 120 deg)
    info = extract_icon_color(
        make_quadrant_png([(235, 35, 35), (245, 120, 20), (245, 205, 25), (240, 80, 30)])
    )
    assert info.is_multicolor is False
    assert info.bucket in {"Red", "Orange", "Yellow"}


def test_palette_with_transparency_and_truncated_png():
    p_rgba = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(p_rgba)
    draw.rectangle([16, 16, 48, 48], fill=(20, 180, 175, 255))
    p_quantized = p_rgba.quantize(colors=16)
    p_bytes = _encode_png(p_quantized)

    info_p = extract_icon_color(p_bytes)
    assert info_p.bucket == "Teal"

    valid_png = make_solid_png((20, 110, 240))
    truncated = valid_png[: len(valid_png) // 2]
    info_trunc = extract_icon_color(truncated)
    assert info_trunc.bucket in COLOR_BUCKETS
    assert info_trunc.hex_color == "#888888"

    info_1bit = extract_icon_color(make_mode_png("1"))
    assert info_1bit.bucket == "White & Light"


def test_color_info_json_round_trip_wire_format():
    info = extract_icon_color(make_solid_png((20, 110, 240)))
    wire = info.to_dict()
    assert set(wire.keys()) == {
        "bucket",
        "primaryHueBucket",
        "hexColor",
        "hue",
        "lightness",
        "isMulticolor",
        "rainbowSortKey",
    }
    assert isinstance(wire["rainbowSortKey"], list)
    assert len(wire["rainbowSortKey"]) == 3

    parsed_json = json.loads(json.dumps(wire))
    restored = ColorInfo.from_dict(parsed_json)
    assert isinstance(restored.rainbow_sort_key, tuple)
    assert isinstance(restored.rainbow_sort_key[0], int)
    assert isinstance(restored.rainbow_sort_key[1], float)
    assert isinstance(restored.rainbow_sort_key[2], float)
    assert restored == info


def test_apply_color_override_all_modes_and_validation():
    fallback = extract_icon_color(None)
    assert fallback.hex_color == "#888888"

    overridden_teal = apply_color_override(fallback, "Teal")
    assert overridden_teal.bucket == "Teal"
    assert overridden_teal.primary_hue_bucket == "Teal"
    assert overridden_teal.is_multicolor is False
    assert overridden_teal.hex_color != "#888888"
    assert overridden_teal.hex_color.startswith("#") and len(overridden_teal.hex_color) == 7

    white_over = apply_color_override(fallback, "White & Light")
    black_over = apply_color_override(fallback, "Black & Dark")
    multi_over = apply_color_override(fallback, "Multicolor")
    assert white_over.hue is None
    assert black_over.hue is None
    assert multi_over.is_multicolor is True
    assert multi_over.primary_hue_bucket in COLOR_BUCKETS[:8]
    assert white_over.rainbow_sort_key < overridden_teal.rainbow_sort_key < black_over.rainbow_sort_key

    with pytest.raises(ValueError):
        apply_color_override(fallback, "Neon")


def test_extract_clean_wallpaper_strips_baked_icons_and_widgets():
    # Simulate an iOS get_wallpaper_preview_image("homescreen") screenshot:
    # deep navy/teal wallpaper with bright white/red icons AND a wide white 4x2 widget spanning inner gutters.
    w, h = 390, 844
    img = Image.new("RGB", (w, h), (10, 45, 75))
    # Paint bright white 4x2 widget block across rows 1-2 (crossing inner gutters x=0.27, 0.50, 0.73)
    for y in range(int(0.10 * h), int(0.32 * h)):
        for x in range(int(0.08 * w), int(0.92 * w)):
            img.putpixel((x, y), (250, 250, 250))
    # Paint vivid red app icons in the 4 columns below
    col_ranges = [(0.08, 0.23), (0.31, 0.46), (0.54, 0.69), (0.77, 0.92)]
    for x0, x1 in col_ranges:
        for y in range(int(0.40 * h), int(0.55 * h)):
            for x in range(int(x0 * w), int(x1 * w)):
                img.putpixel((x, y), (240, 30, 30))

    buf = BytesIO()
    img.save(buf, format="PNG")
    cleaned = extract_clean_wallpaper(buf.getvalue())
    out = Image.open(BytesIO(cleaned)).convert("RGB")
    assert out.size == (390, 844)
    # Sample center & upper-widget regions: zero bright red/white icon/widget bleed!
    for sx, sy in [(195, 180), (195, 400), (80, 400), (310, 400)]:
        r, g, b = out.getpixel((sx, sy))
        assert r < 40, f"Unexpected red/white bleed at {(sx, sy)}: {(r, g, b)}"
        assert b > g > r

    # Corrupt / non-image bytes fall back unchanged without crashing
    assert extract_clean_wallpaper(b"not-a-png") == b"not-a-png"
