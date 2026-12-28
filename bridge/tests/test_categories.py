from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from make_it_tidy.categories import (
    APPLE_BUILTIN_CATEGORIES,
    CategoryEntry,
    CategoryResolver,
    normalize_genre,
)


def test_normalize_genre_merges_variants():
    assert normalize_genre("Book") == "Books"
    assert normalize_genre("Healthcare & Fitness") == "Health & Fitness"
    assert normalize_genre("Social Networking") == "Social"
    assert normalize_genre("Graphics & Design") == "Creative"
    assert normalize_genre("Developer Tools") == "Utilities"
    # Case-insensitive & whitespace handling + passthrough + empty fallback
    assert normalize_genre("  book ") == "Books"
    assert normalize_genre("social networking") == "Social"
    assert normalize_genre("Finance") == "Finance"
    assert normalize_genre("   ") == "Other"


def test_apple_builtin_categories_covers_spec_stock_apps():
    expected = {
        "com.apple.mobilecal": "Productivity",
        "com.apple.mobilemail": "Productivity",
        "com.apple.mobilenotes": "Productivity",
        "com.apple.reminders": "Productivity",
        "com.apple.DocumentsApp": "Productivity",
        "com.apple.freeform": "Productivity",
        "com.apple.camera": "Photo & Video",
        "com.apple.mobileslideshow": "Photo & Video",
        "com.apple.Health": "Health & Fitness",
        "com.apple.Fitness": "Health & Fitness",
        "com.apple.Passbook": "Finance",
        "com.apple.stocks": "Finance",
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
        "com.apple.Music": "Entertainment",
        "com.apple.tv": "Entertainment",
        "com.apple.podcasts": "Entertainment",
        "com.apple.gamecenter": "Entertainment",
        "com.apple.mobilephone": "Social & Communication",
        "com.apple.MobileSMS": "Social & Communication",
        "com.apple.facetime": "Social & Communication",
        "com.apple.MobileAddressBook": "Social & Communication",
        "com.apple.Maps": "Travel & Weather",
        "com.apple.weather": "Travel & Weather",
        "com.apple.iBooks": "Reading",
        "com.apple.news": "Reading",
        "com.apple.mobilesafari": "Utilities",
        "com.apple.AppStore": "Utilities",
        "com.apple.MobileStore": "Utilities",
    }
    for bundle_id, category in expected.items():
        assert APPLE_BUILTIN_CATEGORIES[bundle_id] == category


@pytest.mark.asyncio
async def test_resolution_priority_override_builtin_itunes_storefront_fallback(tmp_path: Path):
    cache_path = tmp_path / "metadata_cache.json"
    overrides_path = tmp_path / "overrides.json"
    overrides_path.write_text(
        json.dumps(
            {
                "categories": {
                    "com.apple.Health": "Custom Health",
                    "com.example.idapp": "Override Wins",
                },
                "colors": {"com.example.idapp": "Blue"},
            }
        ),
        encoding="utf-8",
    )

    calls: list[tuple[str, list[str]]] = []

    async def fake_fetcher(url: str) -> dict[str, Any]:
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        country = qs["country"][0]
        ids = qs["bundleId"][0].split(",")
        calls.append((country, ids))

        if country == "id":
            results = []
            if "com.tomoro.indonesia.ios-app" in ids:
                results.append(
                    {
                        "bundleId": "com.tomoro.indonesia.ios-app",
                        "primaryGenreName": "Food & Drink",
                        "genres": ["Food & Drink"],
                    }
                )
            if "com.amazon.Lassen" in ids:
                results.append(
                    {
                        "bundleId": "com.amazon.Lassen",
                        "primaryGenreName": "Book",
                        "genres": ["Book", "Reference"],
                    }
                )
            return {"resultCount": len(results), "results": results}

        if country == "us":
            results = []
            if "com.usonly.app" in ids:
                results.append(
                    {
                        "bundleId": "com.usonly.app",
                        "primaryGenreName": "Social Networking",
                        "genres": ["Social Networking"],
                    }
                )
            return {"resultCount": len(results), "results": results}

        return {"resultCount": 0, "results": []}

    resolver = CategoryResolver(
        cache_path=cache_path,
        overrides_path=overrides_path,
        primary_storefront="id",
        fallback_storefront="us",
        fetcher=fake_fetcher,
    )

    bundle_ids = [
        "com.apple.Health",
        "com.apple.Fitness",
        "com.example.idapp",
        "com.tomoro.indonesia.ios-app",
        "com.amazon.Lassen",
        "com.usonly.app",
        "com.enterprise.delisted",
    ]
    resolved = await resolver.resolve_many(bundle_ids)

    assert resolved["com.apple.Health"] == CategoryEntry("Custom Health", "override", None)
    assert resolved["com.apple.Fitness"] == CategoryEntry("Health & Fitness", "builtin", None)
    assert resolved["com.example.idapp"] == CategoryEntry("Override Wins", "override", None)
    assert resolved["com.tomoro.indonesia.ios-app"] == CategoryEntry("Food & Drink", "itunes", "id")
    assert resolved["com.amazon.Lassen"] == CategoryEntry("Books", "itunes", "id")
    assert resolved["com.usonly.app"] == CategoryEntry("Social", "itunes", "us")
    assert resolved["com.enterprise.delisted"] == CategoryEntry("Other", "fallback", None)

    # Builtins & overrides must NOT be sent to iTunes; only the 4 third-party IDs go to country=id,
    # and only the 2 misses go to country=us.
    assert calls == [
        ("id", ["com.tomoro.indonesia.ios-app", "com.amazon.Lassen", "com.usonly.app", "com.enterprise.delisted"]),
        ("us", ["com.usonly.app", "com.enterprise.delisted"]),
    ]

    # Cache should store the 3 successful iTunes matches, never the unmatched fallback app.
    cache_data = json.loads(cache_path.read_text(encoding="utf-8"))
    assert set(cache_data.keys()) == {
        "com.tomoro.indonesia.ios-app",
        "com.amazon.Lassen",
        "com.usonly.app",
    }
    assert cache_data["com.amazon.Lassen"]["primaryGenreName"] == "Book"
    assert cache_data["com.usonly.app"]["storefront"] == "us"

    # Second run with failing fetcher should still serve cached entries with zero HTTP calls for them.
    calls.clear()
    resolved_again = await resolver.resolve_many(
        ["com.tomoro.indonesia.ios-app", "com.amazon.Lassen", "com.usonly.app"]
    )
    assert calls == []
    assert resolved_again["com.amazon.Lassen"] == CategoryEntry("Books", "itunes", "id")
    assert resolved_again["com.usonly.app"] == CategoryEntry("Social", "itunes", "us")


@pytest.mark.asyncio
async def test_batching_chunks_by_50_and_respects_cache_ttl(tmp_path: Path):
    cache_path = tmp_path / "metadata_cache.json"
    overrides_path = tmp_path / "overrides.json"

    expired_ts = (datetime.now(timezone.utc) - timedelta(days=31)).isoformat()
    fresh_ts = (datetime.now(timezone.utc) - timedelta(days=5)).isoformat()
    cache_path.write_text(
        json.dumps(
            {
                "com.cached.fresh": {
                    "storefront": "id",
                    "fetchedAt": fresh_ts,
                    "primaryGenreName": "Finance",
                    "genres": ["Finance"],
                },
                "com.cached.expired": {
                    "storefront": "id",
                    "fetchedAt": expired_ts,
                    "primaryGenreName": "Games",
                    "genres": ["Games"],
                },
            }
        ),
        encoding="utf-8",
    )

    primary_batch_sizes: list[int] = []

    async def fake_fetcher(url: str) -> dict[str, Any]:
        qs = parse_qs(urlparse(url).query)
        country = qs["country"][0]
        ids = qs["bundleId"][0].split(",")
        if country == "id":
            primary_batch_sizes.append(len(ids))
        results = [
            {
                "bundleId": bid,
                "primaryGenreName": "Developer Tools" if bid == "com.cached.expired" else "Utilities",
                "genres": ["Utilities"],
            }
            for bid in ids
        ]
        return {"resultCount": len(results), "results": results}

    resolver = CategoryResolver(
        cache_path=cache_path,
        overrides_path=overrides_path,
        ttl_days=30,
        fetcher=fake_fetcher,
    )

    many_ids = ["com.cached.fresh", "com.cached.expired"] + [f"com.batch.app{i}" for i in range(104)]
    resolved = await resolver.resolve_many(many_ids)

    # 104 new + 1 expired = 105 IDs -> batches of 50, 50, 5
    assert primary_batch_sizes == [50, 50, 5]
    assert resolved["com.cached.fresh"] == CategoryEntry("Finance", "itunes", "id")
    assert resolved["com.cached.expired"] == CategoryEntry("Utilities", "itunes", "id")
    assert resolved["com.batch.app103"] == CategoryEntry("Utilities", "itunes", "id")


@pytest.mark.asyncio
async def test_offline_or_rate_limited_lookup_does_not_crash_or_poison_cache(tmp_path: Path):
    cache_path = tmp_path / "metadata_cache.json"
    overrides_path = tmp_path / "overrides.json"
    fresh_ts = datetime.now(timezone.utc).isoformat()
    initial_cache = {
        "com.valid.cached": {
            "storefront": "id",
            "fetchedAt": fresh_ts,
            "primaryGenreName": "Productivity",
            "genres": ["Productivity"],
        }
    }
    cache_path.write_text(json.dumps(initial_cache), encoding="utf-8")
    overrides_path.write_text(
        json.dumps({"categories": {"com.override.app": "Finance"}}),
        encoding="utf-8",
    )

    attempted_urls: list[str] = []

    async def timeout_fetcher(url: str) -> dict[str, Any]:
        attempted_urls.append(url)
        raise TimeoutError("iTunes lookup timed out")

    resolver = CategoryResolver(
        cache_path=cache_path,
        overrides_path=overrides_path,
        fetcher=timeout_fetcher,
    )

    resolved = await resolver.resolve_many(
        ["com.override.app", "com.apple.Health", "com.valid.cached", "com.failing.app"]
    )

    assert resolved["com.override.app"] == CategoryEntry("Finance", "override", None)
    assert resolved["com.apple.Health"] == CategoryEntry("Health & Fitness", "builtin", None)
    assert resolved["com.valid.cached"] == CategoryEntry("Productivity", "itunes", "id")
    assert resolved["com.failing.app"] == CategoryEntry("Other", "fallback", None)

    # Primary failed -> must NOT fall back to country=us
    assert len(attempted_urls) == 1
    assert "country=id" in attempted_urls[0]

    # Cache must NOT be poisoned with "Other" or lose existing valid entries
    after_cache = json.loads(cache_path.read_text(encoding="utf-8"))
    assert after_cache == initial_cache
    assert "com.failing.app" not in after_cache

    # Also verify non-results error payload (e.g. HTTP 429 JSON error object) does not crash or poison
    async def error_payload_fetcher(url: str) -> dict[str, Any]:
        attempted_urls.append(url)
        return {"errorMessage": "HTTP 429 Too Many Requests"}

    resolver_err = CategoryResolver(
        cache_path=cache_path,
        overrides_path=overrides_path,
        fetcher=error_payload_fetcher,
    )
    resolved_err = await resolver_err.resolve_many(["com.failing.app"])
    assert resolved_err["com.failing.app"] == CategoryEntry("Other", "fallback", None)
    assert json.loads(cache_path.read_text(encoding="utf-8")) == initial_cache

    # Recovery on next run retries com.failing.app and caches it
    async def healthy_fetcher(url: str) -> dict[str, Any]:
        return {
            "resultCount": 1,
            "results": [
                {
                    "bundleId": "com.failing.app",
                    "primaryGenreName": "Graphics & Design",
                    "genres": ["Graphics & Design"],
                }
            ],
        }

    resolver_ok = CategoryResolver(
        cache_path=cache_path,
        overrides_path=overrides_path,
        fetcher=healthy_fetcher,
    )
    recovered = await resolver_ok.resolve_many(["com.failing.app"])
    assert recovered["com.failing.app"] == CategoryEntry("Creative", "itunes", "id")
    recovered_cache = json.loads(cache_path.read_text(encoding="utf-8"))
    assert "com.valid.cached" in recovered_cache
    assert recovered_cache["com.failing.app"]["primaryGenreName"] == "Graphics & Design"


def test_set_override_persists_and_preserves_unrelated_keys(tmp_path: Path):
    cache_path = tmp_path / "metadata_cache.json"
    overrides_path = tmp_path / "overrides.json"
    original = {
        "categories": {"com.existing": "Games"},
        "colors": {"com.existing": "Red", "com.other": "Blue"},
        "devices": {"UDID-123": {"widgetSlots": {"1": 8}, "storefront": "id"}},
        "customTopLevel": {"keep": True},
    }
    overrides_path.write_text(json.dumps(original), encoding="utf-8")

    resolver = CategoryResolver(cache_path=cache_path, overrides_path=overrides_path)
    resolver.set_override("com.new.app", "Productivity")

    saved = json.loads(overrides_path.read_text(encoding="utf-8"))
    assert saved["categories"] == {"com.existing": "Games", "com.new.app": "Productivity"}
    assert saved["colors"] == original["colors"]
    assert saved["devices"] == original["devices"]
    assert saved["customTopLevel"] == original["customTopLevel"]

    resolver.set_override("com.existing", None)
    saved_after_delete = json.loads(overrides_path.read_text(encoding="utf-8"))
    assert saved_after_delete["categories"] == {"com.new.app": "Productivity"}
    assert saved_after_delete["colors"] == original["colors"]
    assert saved_after_delete["devices"] == original["devices"]


@pytest.mark.asyncio
async def test_default_aiohttp_fetcher_handles_text_javascript_and_http_429(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    async def handler(request: web.Request) -> web.Response:
        country = request.query.get("country")
        if country == "id":
            payload = {
                "resultCount": 1,
                "results": [
                    {
                        "bundleId": "com.example.ok",
                        "primaryGenreName": "Book",
                        "genres": ["Book"],
                    }
                ],
            }
            # Apple's iTunes endpoint returns text/javascript; charset=utf-8
            return web.Response(
                text=json.dumps(payload),
                content_type="text/javascript",
                charset="utf-8",
            )
        return web.Response(status=429, text="Rate limited")

    app = web.Application()
    app.router.add_get("/lookup", handler)

    async with TestServer(app) as server:
        lookup_url = str(server.make_url("/lookup"))
        monkeypatch.setattr("make_it_tidy.categories.ITUNES_LOOKUP_URL", lookup_url)

        cache_path = tmp_path / "metadata_cache.json"
        overrides_path = tmp_path / "overrides.json"
        resolver = CategoryResolver(
            cache_path=cache_path,
            overrides_path=overrides_path,
            primary_storefront="id",
            fallback_storefront="us",
        )
        # First ID succeeds in primary (text/javascript); second misses primary and hits 429 in fallback
        resolved = await resolver.resolve_many(["com.example.ok", "com.example.ratelimited"])
        assert resolved["com.example.ok"] == CategoryEntry("Books", "itunes", "id")
        assert resolved["com.example.ratelimited"] == CategoryEntry("Other", "fallback", None)

        cache_data = json.loads(cache_path.read_text(encoding="utf-8"))
        assert "com.example.ok" in cache_data
        assert "com.example.ratelimited" not in cache_data
