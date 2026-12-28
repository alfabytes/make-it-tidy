from __future__ import annotations

import hmac
import json
import logging
import re
from collections.abc import Awaitable, Callable
from typing import Any

from aiohttp import web

from make_it_tidy.categories import CategoryEntry, CategoryResolver
from make_it_tidy.colors import COLOR_BUCKETS, apply_color_override, extract_icon_color
from make_it_tidy.device import DeviceService, LayoutValidationError
from make_it_tidy.models import AppItem, LayoutModel
from make_it_tidy.storage import AppStorage
from make_it_tidy.tidy import AppEnrichment, TidyOptions, run_auto_tidy

logger = logging.getLogger(__name__)

CategoryResolverFactory = Callable[[str], CategoryResolver]
Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]

_DEFAULT_STOREFRONT = "id"
_MAX_REQUEST_BYTES = 4 * 1024 * 1024
_IMAGE_QUERY_AUTH_ROUTES: frozenset[str] = frozenset({"icon_png", "wallpaper_png"})
_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_ALLOWED_ORIGIN_RE = re.compile(
    r"^(?:http://(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?|tauri://localhost|http://tauri\.localhost)$"
)
_CORS_ALLOW_METHODS = "GET, POST, PUT, OPTIONS"
_CORS_ALLOW_HEADERS = "Authorization, Content-Type"
_FALLBACK_CATEGORY = CategoryEntry(category="Other", source="fallback", storefront=None)


def _token_matches(candidate: str, expected: str) -> bool:
    return hmac.compare_digest(candidate.encode("utf-8"), expected.encode("utf-8"))


def _extract_bearer_token(auth_header: str) -> str | None:
    if not auth_header.startswith("Bearer "):
        return None
    token_part = auth_header[len("Bearer ") :]
    if not token_part or any(ch.isspace() for ch in token_part):
        return None
    return token_part


def _is_allowed_origin(origin: str | None) -> bool:
    return bool(origin and _ALLOWED_ORIGIN_RE.fullmatch(origin))


def _append_vary_origin(response: web.StreamResponse) -> None:
    existing = response.headers.get("Vary")
    if not existing:
        response.headers["Vary"] = "Origin"
        return
    parts = {part.strip().lower() for part in existing.split(",")}
    if "origin" not in parts:
        response.headers["Vary"] = f"{existing}, Origin"


def _validate_udid(udid: str) -> str:
    if not udid or udid in {".", ".."} or not _SAFE_SEGMENT_RE.fullmatch(udid):
        raise ValueError(f"Invalid udid: {udid!r}")
    return udid


def _optional_connection_type(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str) and value in ("USB", "Network"):
        return value
    raise ValueError(f"Invalid connectionType {value!r}; expected 'USB' or 'Network'.")


def _optional_str_field(data: dict[str, Any], key: str) -> str | None:
    value = data.get(key)
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"Field '{key}' must be a string or null.")
    return value


async def _read_json_object(
    request: web.Request,
    *,
    allow_empty: bool = False,
) -> dict[str, Any]:
    raw_bytes = await request.read()
    if not raw_bytes or not raw_bytes.strip():
        if allow_empty:
            return {}
        raise ValueError("Request body must be a JSON object.")
    try:
        payload = json.loads(raw_bytes)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Invalid JSON request body: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object.")
    return payload


def _parse_enrich_items(raw_items: Any) -> list[AppItem]:
    if not isinstance(raw_items, list):
        raise ValueError("Field 'items' must be a list of item objects.")
    parsed: list[AppItem] = []
    for idx, entry in enumerate(raw_items):
        if not isinstance(entry, dict):
            raise ValueError(f"Item at index {idx} must be a JSON object.")
        item_id = entry.get("id")
        if not isinstance(item_id, str) or not item_id:
            raise ValueError(f"Item at index {idx} must have a non-empty string 'id'.")
        raw_bundle_id = _optional_str_field(entry, "bundleId")
        bundle_id = raw_bundle_id if raw_bundle_id else None
        icon_mod_date = _optional_str_field(entry, "iconModDate")
        display_name = entry.get("displayName")
        raw_key = entry.get("rawKey")
        parsed.append(
            AppItem(
                id=item_id,
                bundle_id=bundle_id,
                display_name=display_name if isinstance(display_name, str) else item_id,
                is_web_clip=bundle_id is None,
                icon_mod_date=icon_mod_date,
                raw_key=raw_key if isinstance(raw_key, str) else item_id,
            )
        )
    return parsed


def _parse_widget_slots(raw_slots: Any) -> dict[str, int]:
    if not isinstance(raw_slots, dict):
        raise ValueError("Field 'widgetSlots' must be an object mapping pageIndex -> int.")
    clean: dict[str, int] = {}
    for raw_key, raw_val in raw_slots.items():
        if isinstance(raw_key, bool) or not isinstance(raw_key, (str, int)):
            raise ValueError(f"Invalid widgetSlots page key: {raw_key!r}")
        key_str = str(raw_key)
        if not key_str.isascii() or not key_str.isdigit():
            raise ValueError(f"Invalid widgetSlots page key: {raw_key!r}")
        page_idx = int(key_str)
        if page_idx < 1:
            raise ValueError(f"widgetSlots page index must be >= 1, got {page_idx}")
        if isinstance(raw_val, bool) or not isinstance(raw_val, int):
            raise ValueError(
                f"widgetSlots value for page {page_idx} must be an integer, got {raw_val!r}"
            )
        if raw_val < 0:
            raise ValueError(
                f"widgetSlots value for page {page_idx} must be >= 0, got {raw_val}"
            )
        clean[str(page_idx)] = raw_val
    return clean


def create_app(
    storage: AppStorage,
    device_service: DeviceService,
    token: str,
    category_resolver_factory: CategoryResolverFactory | None = None,
) -> web.Application:
    """Create the authenticated localhost aiohttp application for Make It Tidy."""
    if not isinstance(token, str) or not token:
        raise ValueError("Bridge auth token must be a non-empty string.")

    def _default_resolver_factory(storefront: str) -> CategoryResolver:
        return CategoryResolver(
            cache_path=storage.metadata_cache_path,
            overrides_path=storage.overrides_path,
            primary_storefront=storefront,
        )

    resolver_factory = (
        category_resolver_factory
        if category_resolver_factory is not None
        else _default_resolver_factory
    )

    @web.middleware
    async def cors_middleware(
        request: web.Request, handler: Handler
    ) -> web.StreamResponse:
        origin = request.headers.get("Origin")
        allowed = _is_allowed_origin(origin)
        if request.method == "OPTIONS":
            response = web.Response(status=204)
            if allowed and origin is not None:
                response.headers["Access-Control-Allow-Origin"] = origin
                response.headers["Access-Control-Allow-Methods"] = _CORS_ALLOW_METHODS
                response.headers["Access-Control-Allow-Headers"] = _CORS_ALLOW_HEADERS
                response.headers["Access-Control-Max-Age"] = "600"
                _append_vary_origin(response)
            return response

        response = await handler(request)
        if allowed and origin is not None:
            response.headers["Access-Control-Allow-Origin"] = origin
            _append_vary_origin(response)
        return response

    @web.middleware
    async def error_middleware(
        request: web.Request, handler: Handler
    ) -> web.StreamResponse:
        try:
            return await handler(request)
        except LayoutValidationError as exc:
            return web.json_response(
                {"error": str(exc), "validation": exc.validation.to_dict()},
                status=400,
            )
        except (ValueError, KeyError) as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except FileNotFoundError as exc:
            return web.json_response({"error": str(exc)}, status=404)
        except web.HTTPException as exc:
            return web.json_response(
                {"error": exc.reason or f"HTTP {exc.status}"},
                status=exc.status,
            )
        except Exception as exc:
            logger.exception("Unhandled error handling %s %s", request.method, request.path)
            return web.json_response(
                {"error": str(exc) or "Internal server error"},
                status=500,
            )

    @web.middleware
    async def auth_middleware(
        request: web.Request, handler: Handler
    ) -> web.StreamResponse:
        if request.path != "/api" and not request.path.startswith("/api/"):
            return await handler(request)

        route = request.match_info.route
        route_name = getattr(route, "name", None)
        allow_query_token = (
            request.method == "GET" and route_name in _IMAGE_QUERY_AUTH_ROUTES
        )

        auth_header = request.headers.get("Authorization")
        if auth_header is not None:
            bearer = _extract_bearer_token(auth_header)
            if bearer is not None and _token_matches(bearer, token):
                return await handler(request)
            return web.json_response({"error": "Unauthorized"}, status=401)

        if allow_query_token:
            query_tokens = request.query.getall("token", [])
            if len(query_tokens) == 1 and _token_matches(query_tokens[0], token):
                return await handler(request)

        return web.json_response({"error": "Unauthorized"}, status=401)

    async def handle_health(request: web.Request) -> web.Response:
        return web.json_response({"ok": True})

    async def handle_list_devices(request: web.Request) -> web.Response:
        devices = await device_service.list_devices()
        return web.json_response({"devices": [device.to_dict() for device in devices]})

    async def handle_pull(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        body = await _read_json_object(request, allow_empty=True)
        connection_type = _optional_connection_type(body.get("connectionType"))
        result = await device_service.pull_device(udid, connection_type=connection_type)
        return web.json_response(result.to_dict())

    async def handle_enrich(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        canonical_udid = await device_service.resolve_canonical_udid(udid)
        body = await _read_json_object(request)
        app_items = _parse_enrich_items(body.get("items"))
        connection_type = _optional_connection_type(body.get("connectionType"))

        raw_storefront = _optional_str_field(body, "storefront")
        if raw_storefront is not None and raw_storefront.strip():
            storefront = raw_storefront.strip()
        else:
            saved_storefront = storage.load_device_prefs(canonical_udid).get("storefront")
            if isinstance(saved_storefront, str) and saved_storefront.strip():
                storefront = saved_storefront.strip()
            else:
                storefront = _DEFAULT_STOREFRONT

        await device_service.fetch_missing_icons(
            canonical_udid, app_items, connection_type=connection_type
        )

        bundle_ids = [item.bundle_id for item in app_items if item.bundle_id]
        resolver = resolver_factory(storefront)
        categories_by_bundle = await resolver.resolve_many(bundle_ids)

        overrides_doc = storage.load_overrides()
        raw_color_overrides = overrides_doc.get("colors", {})
        color_overrides = (
            raw_color_overrides if isinstance(raw_color_overrides, dict) else {}
        )

        metadata: dict[str, dict[str, Any]] = {}
        for item in app_items:
            if item.bundle_id is not None:
                category_entry = categories_by_bundle.get(
                    item.bundle_id, _FALLBACK_CATEGORY
                )
                png_bytes = storage.get_cached_icon(
                    canonical_udid, item.bundle_id, item.icon_mod_date
                )
                raw_override = color_overrides.get(item.bundle_id)
            else:
                category_entry = _FALLBACK_CATEGORY
                png_bytes = None
                raw_override = None

            color_info = extract_icon_color(png_bytes)
            color_overridden = False
            if isinstance(raw_override, str) and raw_override in COLOR_BUCKETS:
                color_info = apply_color_override(color_info, raw_override)
                color_overridden = True

            metadata[item.id] = {
                "category": category_entry.category,
                "categorySource": category_entry.source,
                "color": color_info.to_dict(),
                "colorOverridden": color_overridden,
                "isApple": bool(item.bundle_id and item.bundle_id.startswith("com.apple.")),
            }

        return web.json_response({"metadata": metadata})

    async def handle_get_icon(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        canonical_udid = await device_service.resolve_canonical_udid(udid)
        item_id = request.match_info["item_id"]
        path = storage.icon_path(canonical_udid, item_id)
        if not path.is_file():
            return web.json_response(
                {"error": f"Icon not found for item '{item_id}'."},
                status=404,
            )
        return web.Response(
            body=path.read_bytes(),
            content_type="image/png",
            headers={"Cache-Control": "no-cache"},
        )

    async def handle_get_wallpaper(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        canonical_udid = await device_service.resolve_canonical_udid(udid)
        if request.query.get("raw") == "1":
            path = storage.wallpaper_path(canonical_udid)
            if not path.is_file():
                return web.json_response(
                    {"error": f"Wallpaper not found for device '{udid}'."},
                    status=404,
                )
            body = path.read_bytes()
        else:
            body = storage.get_clean_wallpaper(canonical_udid)
            if body is None:
                return web.json_response(
                    {"error": f"Wallpaper not found for device '{udid}'."},
                    status=404,
                )
        return web.Response(
            body=body,
            content_type="image/png",
            headers={"Cache-Control": "no-cache"},
        )

    async def handle_tidy(request: web.Request) -> web.Response:
        _validate_udid(request.match_info["udid"])
        body = await _read_json_object(request)
        raw_layout = body.get("layout")
        if not isinstance(raw_layout, dict):
            raise ValueError("Field 'layout' must be a JSON object.")
        raw_options = body.get("options")
        if not isinstance(raw_options, dict):
            raise ValueError("Field 'options' must be a JSON object.")
        raw_metadata = body.get("metadata", {})
        if not isinstance(raw_metadata, dict):
            raise ValueError("Field 'metadata' must be a JSON object.")

        layout = LayoutModel.from_dict(raw_layout)
        options = TidyOptions.from_dict(raw_options)
        metadata = {
            str(item_id): AppEnrichment.from_dict(entry)
            for item_id, entry in raw_metadata.items()
        }
        tidied = run_auto_tidy(layout, metadata, options)
        return web.json_response({"layout": tidied.to_dict()})

    async def handle_preview_apply(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        body = await _read_json_object(request)
        raw_layout = body.get("layout")
        if not isinstance(raw_layout, dict):
            raise ValueError("Field 'layout' must be a JSON object.")
        layout = LayoutModel.from_dict(raw_layout)
        connection_type = _optional_connection_type(body.get("connectionType"))
        result = await device_service.preview_apply(
            udid, layout, connection_type=connection_type
        )
        return web.json_response(result.to_dict())

    async def handle_apply(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        body = await _read_json_object(request)
        raw_layout = body.get("layout")
        if not isinstance(raw_layout, dict):
            raise ValueError("Field 'layout' must be a JSON object.")
        layout = LayoutModel.from_dict(raw_layout)
        connection_type = _optional_connection_type(body.get("connectionType"))
        result = await device_service.apply_layout(
            udid, layout, connection_type=connection_type
        )
        return web.json_response(result.to_dict())

    async def handle_list_backups(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        canonical_udid = await device_service.resolve_canonical_udid(udid)
        backups = storage.list_backups(canonical_udid)
        return web.json_response({"backups": [meta.to_dict() for meta in backups]})

    async def handle_create_backup(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        body = await _read_json_object(request, allow_empty=True)
        raw_label = _optional_str_field(body, "label")
        label = raw_label.strip() if raw_label and raw_label.strip() else None
        connection_type = _optional_connection_type(body.get("connectionType"))
        meta = await device_service.create_manual_backup(
            udid, label=label, connection_type=connection_type
        )
        return web.json_response(meta.to_dict())

    async def handle_preview_backup(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        backup_id = request.match_info["backup_id"]
        connection_type = _optional_connection_type(request.query.get("connectionType"))
        preview = await device_service.preview_backup(
            udid, backup_id, connection_type=connection_type
        )
        return web.json_response(preview.to_dict())

    async def handle_preview_restore(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        backup_id = request.match_info["backup_id"]
        body = await _read_json_object(request, allow_empty=True)
        connection_type = _optional_connection_type(body.get("connectionType"))
        preview = await device_service.preview_restore(
            udid, backup_id, connection_type=connection_type
        )
        return web.json_response(preview.to_dict())

    async def handle_restore_backup(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        backup_id = request.match_info["backup_id"]
        body = await _read_json_object(request, allow_empty=True)
        connection_type = _optional_connection_type(body.get("connectionType"))
        result = await device_service.restore_backup(
            udid, backup_id, connection_type=connection_type
        )
        return web.json_response(result.to_dict())

    async def handle_put_override(request: web.Request) -> web.Response:
        bundle_id = request.match_info["bundle_id"]
        if not bundle_id or not bundle_id.strip():
            raise ValueError("Invalid bundle_id: must be non-empty.")
        body = await _read_json_object(request)

        has_category = "category" in body
        has_color = "colorBucket" in body
        category = _optional_str_field(body, "category") if has_category else None
        color_bucket = _optional_str_field(body, "colorBucket") if has_color else None
        if has_color and color_bucket is not None and color_bucket.strip():
            normalized_bucket = color_bucket.strip()
            if normalized_bucket not in COLOR_BUCKETS:
                raise ValueError(
                    f"Invalid color bucket {normalized_bucket!r}; expected one of {COLOR_BUCKETS}."
                )
            color_bucket = normalized_bucket

        if has_category:
            CategoryResolver(
                cache_path=storage.metadata_cache_path,
                overrides_path=storage.overrides_path,
            ).set_override(bundle_id, category)
        if has_color:
            storage.set_color_override(bundle_id, color_bucket)

        return web.json_response({"ok": True})

    async def handle_put_device_prefs(request: web.Request) -> web.Response:
        udid = _validate_udid(request.match_info["udid"])
        canonical_udid = await device_service.resolve_canonical_udid(udid)
        body = await _read_json_object(request)
        has_widget_slots = "widgetSlots" in body
        has_storefront = "storefront" in body
        if not has_widget_slots and not has_storefront:
            raise ValueError("Body must include 'widgetSlots' and/or 'storefront'.")

        prefs = storage.load_device_prefs(canonical_udid)
        if has_widget_slots:
            existing_slots = prefs.get("widgetSlots")
            merged_slots = dict(existing_slots) if isinstance(existing_slots, dict) else {}
            merged_slots.update(_parse_widget_slots(body.get("widgetSlots")))
            prefs["widgetSlots"] = merged_slots
        if has_storefront:
            raw_storefront = _optional_str_field(body, "storefront")
            if raw_storefront is not None and raw_storefront.strip():
                prefs["storefront"] = raw_storefront.strip()
            else:
                prefs.pop("storefront", None)

        storage.save_device_prefs(canonical_udid, prefs)
        return web.json_response({"ok": True})

    app = web.Application(
        middlewares=[cors_middleware, error_middleware, auth_middleware],
        client_max_size=_MAX_REQUEST_BYTES,
    )
    app.add_routes(
        [
            web.get("/api/health", handle_health),
            web.get("/api/devices", handle_list_devices),
            web.post("/api/devices/{udid}/pull", handle_pull),
            web.post("/api/devices/{udid}/enrich", handle_enrich),
            web.get(
                "/api/devices/{udid}/icons/{item_id}",
                handle_get_icon,
                name="icon_png",
            ),
            web.get(
                "/api/devices/{udid}/wallpaper",
                handle_get_wallpaper,
                name="wallpaper_png",
            ),
            web.post("/api/devices/{udid}/tidy", handle_tidy),
            web.post("/api/devices/{udid}/preview-apply", handle_preview_apply),
            web.post("/api/devices/{udid}/apply", handle_apply),
            web.get("/api/devices/{udid}/backups", handle_list_backups),
            web.post("/api/devices/{udid}/backups", handle_create_backup),
            web.get(
                "/api/devices/{udid}/backups/{backup_id}/preview",
                handle_preview_backup,
            ),
            web.post(
                "/api/devices/{udid}/backups/{backup_id}/preview-restore",
                handle_preview_restore,
            ),
            web.post(
                "/api/devices/{udid}/backups/{backup_id}/restore",
                handle_restore_backup,
            ),
            web.put("/api/overrides/{bundle_id}", handle_put_override),
            web.put("/api/devices/{udid}/prefs", handle_put_device_prefs),
        ]
    )
    return app
