from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass

from make_it_tidy.models import (
    AppItem,
    FolderItem,
    LayoutModel,
    PageItem,
    PageModel,
    strip_trailing_empty_pages,
)


@dataclass(slots=True)
class ReconciliationDelta:
    dropped_ids: list[str]
    added_ids: list[str]

    def to_dict(self) -> dict[str, list[str]]:
        return {
            "droppedIds": list(self.dropped_ids),
            "addedIds": list(self.added_ids),
        }


def _collect_live_apps(layout: LayoutModel) -> tuple[dict[str, deque[AppItem]], list[AppItem]]:
    queues: dict[str, deque[AppItem]] = defaultdict(deque)
    ordered: list[AppItem] = []
    for container in (layout.dock, *(page.items for page in layout.pages)):
        for item in container:
            if isinstance(item, FolderItem):
                for app in item.apps:
                    queues[app.id].append(app)
                    ordered.append(app)
            else:
                queues[item.id].append(item)
                ordered.append(item)
    return queues, ordered


def _reconcile_items(
    items: list[PageItem],
    live_queues: dict[str, deque[AppItem]],
    dropped_ids: list[str],
    consumed_live_ids: set[int],
) -> list[PageItem]:
    kept: list[PageItem] = []
    for item in items:
        if isinstance(item, FolderItem):
            kept_apps: list[AppItem] = []
            for app in item.apps:
                queue = live_queues.get(app.id)
                if queue:
                    live_app = queue.popleft()
                    consumed_live_ids.add(id(live_app))
                    kept_apps.append(live_app)
                else:
                    dropped_ids.append(app.id)
            if kept_apps:
                kept.append(
                    FolderItem(
                        id=item.id,
                        display_name=item.display_name,
                        apps=kept_apps,
                    )
                )
        else:
            queue = live_queues.get(item.id)
            if queue:
                live_app = queue.popleft()
                consumed_live_ids.add(id(live_app))
                kept.append(live_app)
            else:
                dropped_ids.append(item.id)
    return kept


def reconcile_layout(
    target: LayoutModel,
    live_layout: LayoutModel,
) -> tuple[LayoutModel, ReconciliationDelta]:
    """Reconcile a target layout against the live phone's current apps."""
    metrics = live_layout.metrics
    slots_per_page = metrics.cols * metrics.rows
    live_queues, live_ordered = _collect_live_apps(live_layout)
    dropped_ids: list[str] = []
    consumed_live_ids: set[int] = set()

    dock = _reconcile_items(target.dock, live_queues, dropped_ids, consumed_live_ids)
    pages = [
        PageModel(
            index=page.index,
            items=_reconcile_items(page.items, live_queues, dropped_ids, consumed_live_ids),
            reserved_widget_slots=page.reserved_widget_slots,
            locked=page.locked,
            original_widget_page_index=page.original_widget_page_index,
        )
        for page in target.pages
    ]

    # Collapse intermediate empty pages only when no widget-bearing page sits at or after them.
    has_widget_at_or_after = [False] * len(pages)
    seen_widget = False
    for idx in range(len(pages) - 1, -1, -1):
        p = pages[idx]
        if p.original_widget_page_index is not None or p.reserved_widget_slots > 0:
            seen_widget = True
        has_widget_at_or_after[idx] = seen_widget

    collapsed_pages: list[PageModel] = []
    for idx, page in enumerate(pages):
        is_empty = len(page.items) == 0 and page.reserved_widget_slots == 0
        if is_empty and not has_widget_at_or_after[idx]:
            continue
        collapsed_pages.append(page)

    # Re-index trailing non-widget run safely without touching widget-anchored pages.
    if not any(
        p.original_widget_page_index is not None or p.reserved_widget_slots > 0
        for p in collapsed_pages
    ):
        for new_idx, page in enumerate(collapsed_pages, start=1):
            page.index = new_idx
    else:
        last_widget_pos = max(
            i
            for i, p in enumerate(collapsed_pages)
            if p.original_widget_page_index is not None or p.reserved_widget_slots > 0
        )
        for i in range(last_widget_pos + 1, len(collapsed_pages)):
            collapsed_pages[i].index = collapsed_pages[i - 1].index + 1

    added_apps = [app for app in live_ordered if id(app) not in consumed_live_ids]
    added_ids = [app.id for app in added_apps]

    # First place one newly added app into any unlocked empty page preceding a
    # widget-bearing page so validate_layout does not reject an intermediate empty page.
    has_widget_after = [False] * len(collapsed_pages)
    seen_widget_after = False
    for idx in range(len(collapsed_pages) - 1, -1, -1):
        has_widget_after[idx] = seen_widget_after
        p = collapsed_pages[idx]
        if p.original_widget_page_index is not None or p.reserved_widget_slots > 0:
            seen_widget_after = True

    remaining_added: deque[AppItem] = deque(added_apps)
    for idx, page in enumerate(collapsed_pages):
        if not remaining_added:
            break
        capacity = slots_per_page - page.reserved_widget_slots
        if (
            not page.locked
            and len(page.items) == 0
            and capacity > 0
            and has_widget_after[idx]
        ):
            page.items.append(remaining_added.popleft())

    for app in remaining_added:
        placed = False
        for page in reversed(collapsed_pages):
            if page.locked:
                continue
            capacity = slots_per_page - page.reserved_widget_slots
            if len(page.items) < capacity:
                page.items.append(app)
                placed = True
                break
        if not placed:
            next_index = (collapsed_pages[-1].index + 1) if collapsed_pages else 1
            collapsed_pages.append(
                PageModel(
                    index=next_index,
                    items=[app],
                    reserved_widget_slots=0,
                    locked=False,
                    original_widget_page_index=None,
                )
            )

    final_pages = strip_trailing_empty_pages(collapsed_pages)
    reconciled = LayoutModel(
        metrics=metrics,
        dock=dock,
        dock_locked=target.dock_locked,
        pages=final_pages,
    )
    return reconciled, ReconciliationDelta(dropped_ids=dropped_ids, added_ids=added_ids)
