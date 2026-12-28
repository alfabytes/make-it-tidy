from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal
from urllib.parse import quote

import aiohttp

ITUNES_LOOKUP_URL = "https://itunes.apple.com/lookup"
ITUNES_BATCH_SIZE = 50

CategorySource = Literal["override", "builtin", "itunes", "fallback"]
JsonFetcher = Callable[[str], Awaitable[dict[str, Any]]]

# Curated mappings for stock Apple iOS first-party apps (Spec §7.1).
APPLE_BUILTIN_CATEGORIES: dict[str, str] = {
    # Productivity
    "com.apple.mobilecal": "Productivity",
    "com.apple.mobilemail": "Productivity",
    "com.apple.mobilenotes": "Productivity",
    "com.apple.reminders": "Productivity",
    "com.apple.DocumentsApp": "Productivity",
    "com.apple.freeform": "Productivity",
    "com.apple.journal": "Productivity",
    "com.apple.iWork.Pages": "Productivity",
    "com.apple.iWork.Numbers": "Productivity",
    "com.apple.iWork.Keynote": "Productivity",
    "com.apple.Passwords": "Productivity",
    # Photo & Video
    "com.apple.camera": "Photo & Video",
    "com.apple.mobileslideshow": "Photo & Video",
    "com.apple.iMovie": "Photo & Video",
    "com.apple.clips": "Photo & Video",
    "com.apple.PhotoBooth": "Photo & Video",
    # Health & Fitness
    "com.apple.Health": "Health & Fitness",
    "com.apple.Fitness": "Health & Fitness",
    # Finance
    "com.apple.Passbook": "Finance",
    "com.apple.stocks": "Finance",
    # Utilities (and system/browser/store essentials)
    "com.apple.Preferences": "Utilities",
    "com.apple.mobiletimer": "Utilities",
    "com.apple.calculator": "Utilities",
    "com.apple.compass": "Utilities",
    "com.apple.measure": "Utilities",
    "com.apple.Magnifier": "Utilities",
    "com.apple.VoiceMemos": "Utilities",
    "com.apple.Translate": "Utilities",
    "com.apple.findmy": "Utilities",
    "com.apple.Home": "Utilities",
    "com.apple.Bridge": "Utilities",
    "com.apple.shortcuts": "Utilities",
    "com.apple.tips": "Utilities",
    "com.apple.mobilesafari": "Utilities",
    "com.apple.AppStore": "Utilities",
    "com.apple.MobileStore": "Utilities",
    "com.apple.Support": "Utilities",
    "com.apple.store.Jolly": "Utilities",
    "com.apple.appleseed.FeedbackAssistant": "Utilities",
    # Entertainment
    "com.apple.Music": "Entertainment",
    "com.apple.tv": "Entertainment",
    "com.apple.podcasts": "Entertainment",
    "com.apple.gamecenter": "Entertainment",
    "com.apple.Games": "Entertainment",
    "com.apple.Classical": "Entertainment",
    "com.apple.GarageBand": "Entertainment",
    "com.apple.Remote": "Entertainment",
    # Social & Communication
    "com.apple.mobilephone": "Social & Communication",
    "com.apple.MobileSMS": "Social & Communication",
    "com.apple.facetime": "Social & Communication",
    "com.apple.MobileAddressBook": "Social & Communication",
    "com.apple.Invites": "Social & Communication",
    # Travel & Weather
    "com.apple.Maps": "Travel & Weather",
    "com.apple.weather": "Travel & Weather",
    # Reading
    "com.apple.iBooks": "Reading",
    "com.apple.news": "Reading",
}

_GENRE_NORMALIZATION: dict[str, str] = {
    "book": "Books",
    "books": "Books",
    "healthcare & fitness": "Health & Fitness",
    "health & fitness": "Health & Fitness",
    "social networking": "Social",
    "social": "Social",
    "graphics & design": "Creative",
    "developer tools": "Utilities",
}


def normalize_genre(raw_genre: str) -> str:
    """Normalize minor App Store genre variants into consistent folder names."""
    cleaned = raw_genre.strip()
    if not cleaned:
        return "Other"
    return _GENRE_NORMALIZATION.get(cleaned.lower(), cleaned)


@dataclass(slots=True)
class CategoryEntry:
    category: str
    source: CategorySource
    storefront: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "category": self.category,
            "source": self.source,
            "storefront": self.storefront,
        }


async def _default_fetcher(url: str) -> dict[str, Any]:
    timeout = aiohttp.ClientTimeout(total=10.0)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.get(url) as response:
            response.raise_for_status()
            # Apple's iTunes Lookup API responds with Content-Type: text/javascript.
            payload = await response.json(content_type=None)
            if not isinstance(payload, dict):
                raise ValueError(
                    f"Expected JSON object from iTunes Lookup API, got {type(payload).__name__}"
                )
            return payload


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2, sort_keys=False)
            handle.write("\n")
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


class CategoryResolver:
    """Resolve app categories using overrides, Apple map, batched iTunes Lookup, and cache."""

    def __init__(
        self,
        cache_path: Path,
        overrides_path: Path,
        primary_storefront: str = "id",
        fallback_storefront: str = "us",
        ttl_days: int = 30,
        fetcher: JsonFetcher | None = None,
    ) -> None:
        self.cache_path = cache_path
        self.overrides_path = overrides_path
        self.primary_storefront = primary_storefront
        self.fallback_storefront = fallback_storefront
        self.ttl_days = ttl_days
        self._fetcher: JsonFetcher = fetcher if fetcher is not None else _default_fetcher

    def _load_overrides_doc(self, *, strict: bool = False) -> dict[str, Any]:
        if not self.overrides_path.exists():
            return {}
        try:
            raw = json.loads(self.overrides_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            if strict:
                raise ValueError(f"Failed to read overrides file {self.overrides_path}: {exc}") from exc
            return {}
        if not isinstance(raw, dict):
            if strict:
                raise ValueError(f"Expected JSON object in {self.overrides_path}")
            return {}
        return raw

    def _load_category_overrides(self) -> dict[str, str]:
        doc = self._load_overrides_doc(strict=False)
        raw_categories = doc.get("categories")
        if not isinstance(raw_categories, dict):
            return {}
        return {
            str(bundle_id): category.strip()
            for bundle_id, category in raw_categories.items()
            if isinstance(bundle_id, str) and isinstance(category, str) and category.strip()
        }

    def set_override(self, bundle_id: str, category: str | None) -> None:
        """Persist or clear a manual category override while preserving unrelated keys."""
        doc = self._load_overrides_doc(strict=True)
        if not doc:
            doc = {"categories": {}, "colors": {}, "devices": {}}
        raw_categories = doc.get("categories")
        categories: dict[str, str] = dict(raw_categories) if isinstance(raw_categories, dict) else {}

        if category is None or not category.strip():
            categories.pop(bundle_id, None)
        else:
            categories[bundle_id] = category.strip()

        doc["categories"] = categories
        _atomic_write_json(self.overrides_path, doc)

    def _load_cache(self) -> dict[str, dict[str, Any]]:
        if not self.cache_path.exists():
            return {}
        try:
            raw = json.loads(self.cache_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        if not isinstance(raw, dict):
            return {}
        return {
            str(key): value
            for key, value in raw.items()
            if isinstance(key, str) and isinstance(value, dict)
        }

    def _valid_cached_entry(self, entry: dict[str, Any], now: datetime) -> CategoryEntry | None:
        raw_genre = entry.get("primaryGenreName")
        fetched_at_raw = entry.get("fetchedAt")
        if not isinstance(raw_genre, str) or not raw_genre.strip():
            return None
        if not isinstance(fetched_at_raw, str):
            return None
        try:
            fetched_at = datetime.fromisoformat(fetched_at_raw)
        except ValueError:
            return None
        if fetched_at.tzinfo is None:
            fetched_at = fetched_at.replace(tzinfo=timezone.utc)
        if now - fetched_at > timedelta(days=self.ttl_days):
            return None
        storefront_raw = entry.get("storefront")
        storefront = str(storefront_raw) if isinstance(storefront_raw, str) and storefront_raw else None
        return CategoryEntry(
            category=normalize_genre(raw_genre),
            source="itunes",
            storefront=storefront,
        )

    def _build_lookup_url(self, bundle_ids: list[str], storefront: str) -> str:
        encoded_ids = ",".join(quote(bid, safe=".-_") for bid in bundle_ids)
        encoded_country = quote(storefront, safe="")
        return f"{ITUNES_LOOKUP_URL}?bundleId={encoded_ids}&country={encoded_country}"

    async def _fetch_chunk(
        self, chunk: list[str], storefront: str
    ) -> tuple[bool, dict[str, dict[str, Any]]]:
        url = self._build_lookup_url(chunk, storefront)
        try:
            payload = await self._fetcher(url)
        except Exception:
            return False, {}

        if not isinstance(payload, dict):
            return False, {}
        results = payload.get("results")
        if not isinstance(results, list):
            return False, {}

        requested_exact = set(chunk)
        requested_lower = {bid.lower(): bid for bid in chunk}
        matched: dict[str, dict[str, Any]] = {}

        for item in results:
            if not isinstance(item, dict):
                continue
            raw_bid = item.get("bundleId")
            raw_genre = item.get("primaryGenreName")
            if not isinstance(raw_bid, str) or not isinstance(raw_genre, str) or not raw_genre.strip():
                continue
            if raw_bid in requested_exact:
                target_bid = raw_bid
            else:
                target_bid = requested_lower.get(raw_bid.lower(), "")
            if target_bid:
                matched[target_bid] = item

        return True, matched

    def _record_itunes_matches(
        self,
        matches: dict[str, dict[str, Any]],
        storefront: str,
        now_iso: str,
        resolved: dict[str, CategoryEntry],
        new_cache_entries: dict[str, dict[str, Any]],
    ) -> None:
        for bundle_id, item in matches.items():
            raw_genre = str(item["primaryGenreName"]).strip()
            resolved[bundle_id] = CategoryEntry(
                category=normalize_genre(raw_genre),
                source="itunes",
                storefront=storefront,
            )
            raw_genres = item.get("genres")
            genres = [str(g) for g in raw_genres if isinstance(g, str)] if isinstance(raw_genres, list) else []
            new_cache_entries[bundle_id] = {
                "storefront": storefront,
                "fetchedAt": now_iso,
                "primaryGenreName": raw_genre,
                "genres": genres,
            }

    async def resolve_many(self, bundle_ids: list[str]) -> dict[str, CategoryEntry]:
        """Resolve categories for bundle IDs using priority: override > builtin > cache > iTunes > fallback."""
        if not bundle_ids:
            return {}

        overrides = self._load_category_overrides()
        cache = self._load_cache()
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()

        resolved: dict[str, CategoryEntry] = {}
        pending_ids: list[str] = []
        seen_ids: set[str] = set()

        for bundle_id in bundle_ids:
            if bundle_id in seen_ids:
                continue
            seen_ids.add(bundle_id)

            if not bundle_id or not bundle_id.strip():
                resolved[bundle_id] = CategoryEntry(category="Other", source="fallback", storefront=None)
                continue

            if bundle_id in overrides:
                resolved[bundle_id] = CategoryEntry(
                    category=overrides[bundle_id],
                    source="override",
                    storefront=None,
                )
                continue

            if bundle_id in APPLE_BUILTIN_CATEGORIES:
                resolved[bundle_id] = CategoryEntry(
                    category=APPLE_BUILTIN_CATEGORIES[bundle_id],
                    source="builtin",
                    storefront=None,
                )
                continue

            cached_raw = cache.get(bundle_id)
            if cached_raw is not None:
                cached_entry = self._valid_cached_entry(cached_raw, now)
                if cached_entry is not None:
                    resolved[bundle_id] = cached_entry
                    continue

            pending_ids.append(bundle_id)

        new_cache_entries: dict[str, dict[str, Any]] = {}
        for start in range(0, len(pending_ids), ITUNES_BATCH_SIZE):
            chunk = pending_ids[start : start + ITUNES_BATCH_SIZE]
            primary_ok, primary_matches = await self._fetch_chunk(chunk, self.primary_storefront)
            if not primary_ok:
                # Never fall back or poison cache when primary storefront lookup failed.
                continue

            self._record_itunes_matches(
                primary_matches,
                self.primary_storefront,
                now_iso,
                resolved,
                new_cache_entries,
            )

            missing = [bid for bid in chunk if bid not in primary_matches]
            if (
                missing
                and self.fallback_storefront
                and self.fallback_storefront.lower() != self.primary_storefront.lower()
            ):
                fallback_ok, fallback_matches = await self._fetch_chunk(
                    missing, self.fallback_storefront
                )
                if fallback_ok:
                    self._record_itunes_matches(
                        fallback_matches,
                        self.fallback_storefront,
                        now_iso,
                        resolved,
                        new_cache_entries,
                    )

        if new_cache_entries:
            updated_cache = dict(cache)
            updated_cache.update(new_cache_entries)
            _atomic_write_json(self.cache_path, updated_cache)

        for bundle_id in seen_ids:
            if bundle_id not in resolved:
                resolved[bundle_id] = CategoryEntry(
                    category="Other",
                    source="fallback",
                    storefront=None,
                )

        return resolved
