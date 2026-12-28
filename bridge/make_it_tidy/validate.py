from __future__ import annotations

import math
from collections import Counter
from dataclasses import dataclass
from typing import Any

from make_it_tidy.models import (
    FolderItem,
    LayoutModel,
    all_item_ids,
    strip_trailing_empty_pages,
)


@dataclass(slots=True)
class ValidationResult:
    ok: bool
    errors: list[str]
    warnings: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "errors": list(self.errors),
            "warnings": list(self.warnings),
        }


def validate_layout(
    layout: LayoutModel,
    expected_item_ids: list[str],
    app_library_only_ids: list[str] | None = None,
) -> ValidationResult:
    """Validate all hard pre-write invariants and emit confirmable warnings."""
    errors: list[str] = []
    warnings: list[str] = []
    metrics = layout.metrics
    slots_per_page = metrics.cols * metrics.rows
    folder_slots = metrics.folder_cols * metrics.folder_rows

    effective_pages = strip_trailing_empty_pages(layout.pages)

    if len(effective_pages) > metrics.max_pages:
        errors.append(
            f"Layout has {len(effective_pages)} pages, exceeding maxPages ({metrics.max_pages})."
        )

    if len(layout.dock) > metrics.dock_max:
        errors.append(
            f"Dock has {len(layout.dock)} items, exceeding dockMax ({metrics.dock_max})."
        )

    actual_counts = Counter(all_item_ids(layout))
    expected_counts = Counter(expected_item_ids)
    if actual_counts != expected_counts:
        missing = sorted((expected_counts - actual_counts).elements())
        extra = sorted((actual_counts - expected_counts).elements())
        parts: list[str] = []
        if missing:
            parts.append(f"missing {missing[:10]}" + ("..." if len(missing) > 10 else ""))
        if extra:
            parts.append(f"extra/duplicate {extra[:10]}" + ("..." if len(extra) > 10 else ""))
        errors.append(f"Item set mismatch: {'; '.join(parts)}.")

    # Check folder sub-page limits in Dock and all pages.
    for location, items in [("Dock", layout.dock), *(
        (f"Page {page.index}", page.items) for page in effective_pages
    )]:
        for item in items:
            if not isinstance(item, FolderItem):
                continue
            if folder_slots <= 0:
                errors.append(
                    f"Folder '{item.display_name}' on {location} has invalid folder capacity ({folder_slots})."
                )
                continue
            sub_pages = math.ceil(len(item.apps) / folder_slots) if item.apps else 0
            if sub_pages > metrics.folder_max_pages:
                errors.append(
                    f"Folder '{item.display_name}' on {location} needs {sub_pages} sub-pages, "
                    f"exceeding folderMaxPages ({metrics.folder_max_pages})."
                )

    for position, page in enumerate(effective_pages, start=1):
        if page.reserved_widget_slots < 0 or page.reserved_widget_slots > slots_per_page:
            errors.append(
                f"Page {page.index} has invalid reservedWidgetSlots={page.reserved_widget_slots} "
                f"(must be 0..{slots_per_page})."
            )
        else:
            capacity = slots_per_page - page.reserved_widget_slots
            if len(page.items) > capacity:
                errors.append(
                    f"Page {page.index} has {len(page.items)} items, exceeding capacity {capacity} "
                    f"({slots_per_page} slots minus {page.reserved_widget_slots} reserved widget slots)."
                )

        if page.reserved_widget_slots > 0 and page.original_widget_page_index is None:
            errors.append(
                f"Widget-bearing page {page.index} has reservedWidgetSlots="
                f"{page.reserved_widget_slots} but is missing originalWidgetPageIndex."
            )
        elif page.original_widget_page_index is not None and (
            page.index != page.original_widget_page_index
            or position != page.original_widget_page_index
        ):
            errors.append(
                f"Widget-bearing page originally at index {page.original_widget_page_index} "
                f"moved to index {page.index} (position {position})."
            )

        is_intermediate = position < len(effective_pages)
        is_allowed_widget_only = page.locked and page.reserved_widget_slots == slots_per_page
        if is_intermediate and len(page.items) == 0 and not is_allowed_widget_only:
            errors.append(
                f"Intermediate empty page at index {page.index} before non-empty/widget pages is not allowed."
            )

    if app_library_only_ids:
        sample = ", ".join(app_library_only_ids[:5])
        suffix = "..." if len(app_library_only_ids) > 5 else ""
        warnings.append(
            f"{len(app_library_only_ids)} App Library-only app(s) detected ({sample}{suffix}); "
            "iOS may place omitted apps back onto the Home Screen when applying."
        )

    return ValidationResult(ok=len(errors) == 0, errors=errors, warnings=warnings)
