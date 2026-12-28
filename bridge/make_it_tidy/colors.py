from __future__ import annotations

import colorsys
from dataclasses import dataclass
from io import BytesIO
import math
from typing import Any

from PIL import Image, ImageFilter

COLOR_BUCKETS: tuple[str, ...] = (
    "Red",
    "Orange",
    "Yellow",
    "Green",
    "Teal",
    "Blue",
    "Purple",
    "Pink",
    "Multicolor",
    "White & Light",
    "Black & Dark",
)

_CHROMATIC_BUCKETS: tuple[str, ...] = COLOR_BUCKETS[:8]

_FALLBACK_HEX = "#888888"
_FALLBACK_LIGHTNESS = round(136 / 255, 4)

_ANALYSIS_SIZE = 64
_BORDER_RATIO = 0.10
_ALPHA_THRESHOLD = 128

_CHROMATIC_SAT_MIN = 0.22
_CHROMATIC_VAL_MIN = 0.12
# V can reach 1.0 for pure vivid primaries (#FF0000, iOS #007AFF); bound washed-out whites via HSL lightness.
_CHROMATIC_LIGHTNESS_MAX = 0.96
_CHROMATIC_FRACTION_MIN = 0.15

_MULTICOLOR_MIN_BUCKETS = 3
_MULTICOLOR_BUCKET_FRACTION_MIN = 0.15
_MULTICOLOR_SPREAD_DEG_MIN = 120.0
_ACHROMATIC_LIGHT_MIN = 0.45

_RED_WRAP_START_DEG = 350.0

_HUE_BUCKET_RANGES: tuple[tuple[str, float, float], ...] = (
    ("Red", 0.0, 18.0),
    ("Orange", 18.0, 45.0),
    ("Yellow", 45.0, 72.0),
    ("Green", 72.0, 160.0),
    ("Teal", 160.0, 200.0),
    ("Blue", 200.0, 255.0),
    ("Purple", 255.0, 305.0),
    ("Pink", 305.0, _RED_WRAP_START_DEG),
)

_CANONICAL_BUCKET_DEFAULTS: dict[str, tuple[float | None, float, str]] = {
    "Red": (0.0, 0.50, "#ef4444"),
    "Orange": (30.0, 0.50, "#f97316"),
    "Yellow": (52.0, 0.50, "#eab308"),
    "Green": (135.0, 0.45, "#22c55e"),
    "Teal": (180.0, 0.45, "#14b8a6"),
    "Blue": (215.0, 0.50, "#3b82f6"),
    "Purple": (275.0, 0.50, "#a855f7"),
    "Pink": (330.0, 0.60, "#ec4899"),
    "Multicolor": (0.0, 0.50, "#8b5cf6"),
    "White & Light": (None, 0.90, "#f3f4f6"),
    "Black & Dark": (None, 0.15, "#1f2937"),
}


@dataclass(slots=True)
class ColorInfo:
    bucket: str
    primary_hue_bucket: str
    hex_color: str
    hue: float | None
    lightness: float
    is_multicolor: bool
    rainbow_sort_key: tuple[int, float, float]

    def to_dict(self) -> dict[str, Any]:
        return {
            "bucket": self.bucket,
            "primaryHueBucket": self.primary_hue_bucket,
            "hexColor": self.hex_color,
            "hue": self.hue,
            "lightness": self.lightness,
            "isMulticolor": self.is_multicolor,
            "rainbowSortKey": [
                int(self.rainbow_sort_key[0]),
                float(self.rainbow_sort_key[1]),
                float(self.rainbow_sort_key[2]),
            ],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> ColorInfo:
        raw_key = data["rainbowSortKey"]
        if not isinstance(raw_key, (list, tuple)) or len(raw_key) != 3:
            raise ValueError(
                f"Expected 3-element rainbowSortKey, got {raw_key!r}"
            )
        raw_hue = data.get("hue")
        return cls(
            bucket=str(data["bucket"]),
            primary_hue_bucket=str(data["primaryHueBucket"]),
            hex_color=str(data["hexColor"]),
            hue=None if raw_hue is None else float(raw_hue),
            lightness=float(data["lightness"]),
            is_multicolor=bool(data["isMulticolor"]),
            rainbow_sort_key=(int(raw_key[0]), float(raw_key[1]), float(raw_key[2])),
        )


@dataclass(slots=True)
class _BucketAccum:
    count: int = 0
    weight_sum: float = 0.0
    r_sum: float = 0.0
    g_sum: float = 0.0
    b_sum: float = 0.0
    l_sum: float = 0.0
    sin_sum: float = 0.0
    cos_sum: float = 0.0

    def add(
        self, r: int, g: int, b: int, hue_deg: float, lightness: float, weight: float
    ) -> None:
        self.count += 1
        self.weight_sum += weight
        self.r_sum += r * weight
        self.g_sum += g * weight
        self.b_sum += b * weight
        self.l_sum += lightness * weight
        rad = math.radians(hue_deg)
        self.sin_sum += math.sin(rad) * weight
        self.cos_sum += math.cos(rad) * weight

    def mean_hue_deg(self) -> float:
        angle = math.degrees(math.atan2(self.sin_sum, self.cos_sum)) % 360.0
        return round(angle, 2) % 360.0

    def mean_rgb(self) -> tuple[float, float, float]:
        if self.weight_sum <= 0.0:
            return (136.0, 136.0, 136.0)
        return (
            self.r_sum / self.weight_sum,
            self.g_sum / self.weight_sum,
            self.b_sum / self.weight_sum,
        )

    def mean_lightness(self) -> float:
        if self.weight_sum <= 0.0:
            return 0.5
        return round(self.l_sum / self.weight_sum, 4)


def _hue_to_bucket(hue_deg: float) -> str:
    hue = hue_deg % 360.0
    for bucket, low, high in _HUE_BUCKET_RANGES:
        if low <= hue < high:
            return bucket
    return "Red"


def _sort_hue(hue_deg: float) -> float:
    """Shift wrap-around Red hues [350, 360) below 0 so all Red icons sort before Orange."""
    hue = hue_deg % 360.0
    return hue - 360.0 if hue >= _RED_WRAP_START_DEG else hue


def _rainbow_sort_key(
    bucket: str, hue_deg: float | None, lightness: float
) -> tuple[int, float, float]:
    if bucket == "White & Light":
        return (0, round(-lightness, 4), 0.0)
    if bucket == "Black & Dark":
        return (2, round(-lightness, 4), 0.0)
    effective_hue = hue_deg if hue_deg is not None else 0.0
    return (1, round(_sort_hue(effective_hue), 2), round(-lightness, 4))


def _circular_spread_deg(angles_deg: list[float]) -> float:
    if len(angles_deg) < 2:
        return 0.0
    ordered = sorted(angle % 360.0 for angle in angles_deg)
    max_gap = max(ordered[i + 1] - ordered[i] for i in range(len(ordered) - 1))
    wrap_gap = (360.0 - ordered[-1]) + ordered[0]
    max_gap = max(max_gap, wrap_gap)
    return 360.0 - max_gap


def _rgb_to_hex(r: float, g: float, b: float) -> str:
    ri = max(0, min(255, int(round(r))))
    gi = max(0, min(255, int(round(g))))
    bi = max(0, min(255, int(round(b))))
    return f"#{ri:02x}{gi:02x}{bi:02x}"


def _fallback_color_info() -> ColorInfo:
    return ColorInfo(
        bucket="White & Light",
        primary_hue_bucket="White & Light",
        hex_color=_FALLBACK_HEX,
        hue=None,
        lightness=_FALLBACK_LIGHTNESS,
        is_multicolor=False,
        rainbow_sort_key=_rainbow_sort_key("White & Light", None, _FALLBACK_LIGHTNESS),
    )


def _decode_rgba(png_bytes: bytes | None) -> Image.Image | None:
    if not isinstance(png_bytes, (bytes, bytearray, memoryview)) or len(png_bytes) == 0:
        return None
    try:
        with Image.open(BytesIO(png_bytes)) as img:
            if img.width <= 0 or img.height <= 0:
                return None
            return img.convert("RGBA")
    except Exception:
        return None


def _is_valid_nonfallback_hex(hex_color: str) -> bool:
    if not isinstance(hex_color, str) or len(hex_color) != 7 or not hex_color.startswith("#"):
        return False
    if hex_color.lower() == _FALLBACK_HEX:
        return False
    try:
        int(hex_color[1:], 16)
    except ValueError:
        return False
    return True


def extract_icon_color(png_bytes: bytes | None) -> ColorInfo:
    """Extract perceptual dominant color bucket and rainbow sort key from PNG bytes."""
    rgba = _decode_rgba(png_bytes)
    if rgba is None:
        return _fallback_color_info()

    resized = rgba.resize((_ANALYSIS_SIZE, _ANALYSIS_SIZE), Image.Resampling.BILINEAR)
    margin = int(round(_ANALYSIS_SIZE * _BORDER_RATIO))
    cropped = resized.crop((margin, margin, _ANALYSIS_SIZE - margin, _ANALYSIS_SIZE - margin))

    opaque_pixels = [
        (r, g, b)
        for r, g, b, a in cropped.get_flattened_data()
        if a >= _ALPHA_THRESHOLD
    ]
    opaque_count = len(opaque_pixels)
    if opaque_count == 0:
        return _fallback_color_info()

    bucket_accums: dict[str, _BucketAccum] = {b: _BucketAccum() for b in _CHROMATIC_BUCKETS}
    all_chromatic = _BucketAccum()
    total_r = 0.0
    total_g = 0.0
    total_b = 0.0
    total_l = 0.0

    for r, g, b in opaque_pixels:
        rf = r / 255.0
        gf = g / 255.0
        bf = b / 255.0
        h, s, v = colorsys.rgb_to_hsv(rf, gf, bf)
        lightness = (max(rf, gf, bf) + min(rf, gf, bf)) / 2.0

        total_r += r
        total_g += g
        total_b += b
        total_l += lightness

        if s >= _CHROMATIC_SAT_MIN and v >= _CHROMATIC_VAL_MIN and lightness <= _CHROMATIC_LIGHTNESS_MAX:
            hue_deg = (h * 360.0) % 360.0
            weight = max(s * v, 1e-4)
            hue_bucket = _hue_to_bucket(hue_deg)
            bucket_accums[hue_bucket].add(r, g, b, hue_deg, lightness, weight)
            all_chromatic.add(r, g, b, hue_deg, lightness, weight)

    chromatic_fraction = all_chromatic.count / opaque_count
    if chromatic_fraction >= _CHROMATIC_FRACTION_MIN and all_chromatic.count > 0:
        primary_hue_bucket = max(
            _CHROMATIC_BUCKETS,
            key=lambda b: bucket_accums[b].weight_sum,
        )
        qualifying_buckets = [
            b
            for b in _CHROMATIC_BUCKETS
            if (bucket_accums[b].count / all_chromatic.count) >= _MULTICOLOR_BUCKET_FRACTION_MIN
        ]
        qualifying_hues = [bucket_accums[b].mean_hue_deg() for b in qualifying_buckets]
        is_multicolor = (
            len(qualifying_buckets) >= _MULTICOLOR_MIN_BUCKETS
            and _circular_spread_deg(qualifying_hues) >= _MULTICOLOR_SPREAD_DEG_MIN
        )
        bucket = "Multicolor" if is_multicolor else primary_hue_bucket
        primary_accum = bucket_accums[primary_hue_bucket]
        hue = primary_accum.mean_hue_deg()
        color_source = primary_accum if is_multicolor else all_chromatic
        hex_color = _rgb_to_hex(*color_source.mean_rgb())
        lightness = color_source.mean_lightness()
        return ColorInfo(
            bucket=bucket,
            primary_hue_bucket=primary_hue_bucket,
            hex_color=hex_color,
            hue=hue,
            lightness=lightness,
            is_multicolor=is_multicolor,
            rainbow_sort_key=_rainbow_sort_key(bucket, hue, lightness),
        )

    mean_lightness = round(total_l / opaque_count, 4)
    achromatic_bucket = (
        "Black & Dark" if mean_lightness < _ACHROMATIC_LIGHT_MIN else "White & Light"
    )
    hex_color = _rgb_to_hex(
        total_r / opaque_count,
        total_g / opaque_count,
        total_b / opaque_count,
    )
    return ColorInfo(
        bucket=achromatic_bucket,
        primary_hue_bucket=achromatic_bucket,
        hex_color=hex_color,
        hue=None,
        lightness=mean_lightness,
        is_multicolor=False,
        rainbow_sort_key=_rainbow_sort_key(achromatic_bucket, None, mean_lightness),
    )


def apply_color_override(info: ColorInfo, bucket_override: str) -> ColorInfo:
    """Apply a user bucket override while keeping rainbow sort keys and hex valid."""
    if bucket_override not in COLOR_BUCKETS:
        raise ValueError(
            f"Invalid color bucket {bucket_override!r}; expected one of {COLOR_BUCKETS}"
        )

    canonical_hue, canonical_lightness, canonical_hex = _CANONICAL_BUCKET_DEFAULTS[bucket_override]
    has_real_hex = _is_valid_nonfallback_hex(info.hex_color)
    hex_color = info.hex_color if has_real_hex else canonical_hex

    if bucket_override == "White & Light":
        lightness = info.lightness if (has_real_hex and info.lightness >= _ACHROMATIC_LIGHT_MIN) else canonical_lightness
        return ColorInfo(
            bucket="White & Light",
            primary_hue_bucket="White & Light",
            hex_color=hex_color,
            hue=None,
            lightness=lightness,
            is_multicolor=False,
            rainbow_sort_key=_rainbow_sort_key("White & Light", None, lightness),
        )

    if bucket_override == "Black & Dark":
        lightness = info.lightness if (has_real_hex and info.lightness < _ACHROMATIC_LIGHT_MIN) else canonical_lightness
        return ColorInfo(
            bucket="Black & Dark",
            primary_hue_bucket="Black & Dark",
            hex_color=hex_color,
            hue=None,
            lightness=lightness,
            is_multicolor=False,
            rainbow_sort_key=_rainbow_sort_key("Black & Dark", None, lightness),
        )

    if bucket_override == "Multicolor":
        if info.primary_hue_bucket in _CHROMATIC_BUCKETS and info.hue is not None:
            primary_hue_bucket = info.primary_hue_bucket
            hue = info.hue
            lightness = info.lightness
        else:
            primary_hue_bucket = "Red"
            hue = canonical_hue if canonical_hue is not None else 0.0
            lightness = canonical_lightness
        return ColorInfo(
            bucket="Multicolor",
            primary_hue_bucket=primary_hue_bucket,
            hex_color=hex_color,
            hue=hue,
            lightness=lightness,
            is_multicolor=True,
            rainbow_sort_key=_rainbow_sort_key("Multicolor", hue, lightness),
        )

    # One of the 8 chromatic buckets.
    if info.hue is not None and _hue_to_bucket(info.hue) == bucket_override:
        hue = info.hue
    else:
        hue = canonical_hue if canonical_hue is not None else 0.0
    lightness = info.lightness if has_real_hex else canonical_lightness
    return ColorInfo(
        bucket=bucket_override,
        primary_hue_bucket=bucket_override,
        hex_color=hex_color,
        hue=hue,
        lightness=lightness,
        is_multicolor=False,
        rainbow_sort_key=_rainbow_sort_key(bucket_override, hue, lightness),
    )


_WALLPAPER_GUTTERS_X: tuple[float, ...] = (0.025, 0.27, 0.50, 0.73, 0.975)
_WALLPAPER_SAMPLE_ROWS = 48
_WALLPAPER_OUT_SIZE = (390, 844)
_WALLPAPER_BLUR_RADIUS = 28
_WALLPAPER_EDGE_OUTLIER_DIFF = 75


def extract_clean_wallpaper(png_bytes: bytes) -> bytes:
    """Convert an iOS SpringBoard Home Screen wallpaper preview into an icon-free ambient backdrop.

    Apple's ``get_wallpaper_preview_image("homescreen")`` returns a full Home Screen snapshot
    with stock icons, badges, status bar, page dots, and Dock baked in. Sampling the vertical
    gutters (with edge-interpolation outlier rejection for wide widgets/badges) and smoothing
    produces a clean gradient preserving the device's real wallpaper palette and lighting.
    Returns ``png_bytes`` unchanged if the payload is not a decodable image.
    """
    if not png_bytes:
        return png_bytes
    try:
        with Image.open(BytesIO(png_bytes)) as opened:
            if opened.width < 16 or opened.height < 16:
                return png_bytes
            img = opened.convert("RGB")
    except Exception:
        return png_bytes

    w, h = img.size
    px_in = img.load()
    if px_in is None:
        return png_bytes

    small = Image.new("RGB", (len(_WALLPAPER_GUTTERS_X), _WALLPAPER_SAMPLE_ROWS))
    px_out = small.load()
    if px_out is None:
        return png_bytes

    def _median_patch(cx: int, cy: int) -> tuple[int, int, int]:
        rs: list[int] = []
        gs: list[int] = []
        bs: list[int] = []
        for dy in (-4, -2, 0, 2, 4):
            ny = max(0, min(h - 1, cy + dy))
            for dx in (-4, -2, 0, 2, 4):
                nx = max(0, min(w - 1, cx + dx))
                r, g, b = px_in[nx, ny]
                rs.append(r)
                gs.append(g)
                bs.append(b)
        rs.sort()
        gs.sort()
        bs.sort()
        mid = len(rs) // 2
        return (rs[mid], gs[mid], bs[mid])

    for yi in range(_WALLPAPER_SAMPLE_ROWS):
        y = int((0.06 + (yi / (_WALLPAPER_SAMPLE_ROWS - 1)) * 0.76) * h)
        row_samples = [_median_patch(int(xf * w), y) for xf in _WALLPAPER_GUTTERS_X]
        left_rgb = row_samples[0]
        right_rgb = row_samples[-1]

        px_out[0, yi] = left_rgb
        px_out[len(_WALLPAPER_GUTTERS_X) - 1, yi] = right_rgb

        for xi in range(1, len(_WALLPAPER_GUTTERS_X) - 1):
            t = (_WALLPAPER_GUTTERS_X[xi] - _WALLPAPER_GUTTERS_X[0]) / (
                _WALLPAPER_GUTTERS_X[-1] - _WALLPAPER_GUTTERS_X[0]
            )
            edge_rgb = (
                int(round(left_rgb[0] + (right_rgb[0] - left_rgb[0]) * t)),
                int(round(left_rgb[1] + (right_rgb[1] - left_rgb[1]) * t)),
                int(round(left_rgb[2] + (right_rgb[2] - left_rgb[2]) * t)),
            )
            sample = row_samples[xi]
            max_diff = max(
                abs(sample[0] - edge_rgb[0]),
                abs(sample[1] - edge_rgb[1]),
                abs(sample[2] - edge_rgb[2]),
            )
            px_out[xi, yi] = edge_rgb if max_diff > _WALLPAPER_EDGE_OUTLIER_DIFF else sample

    cleaned = small.resize(_WALLPAPER_OUT_SIZE, Image.Resampling.BICUBIC).filter(
        ImageFilter.GaussianBlur(radius=_WALLPAPER_BLUR_RADIUS)
    )
    out_buf = BytesIO()
    cleaned.save(out_buf, format="PNG")
    return out_buf.getvalue()
