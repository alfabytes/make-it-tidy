# Contributing to Make It Tidy

Contributions, bug reports, and ideas are welcome!

## Local Setup

Prerequisites: macOS, [uv](https://docs.astral.sh/uv/), Node.js 20+, and Rust (`cargo`).

```bash
npm install
uv sync --project bridge --all-extras
```

## Running Tests

Every PR should keep all three test suites green with zero warnings:

```bash
uv run --project bridge pytest bridge/tests/ -v
cargo test --manifest-path src-tauri/Cargo.toml
npx vitest run
npx tsc --noEmit
```

Unit tests never connect to a physical iPhone — `DeviceService` tests inject a fake client protocol.

## Safety Invariants (Do Not Break)

SpringBoard's `com.apple.springboardservices` protocol is unforgiving. Keep these invariants intact:

1. **Lossless plist round-tripping:** Preserve verbatim original app/web-clip dicts (`iconModDate`, `bundleVersion`, `displayIdentifier`, unknown keys) keyed by `raw_key` when serializing `set_icon_state` payloads.
2. **Zero-loss app invariant:** After live-drift reconciliation, `Counter(output_item_ids) == Counter(live_input_item_ids)` must always hold before writing.
3. **Backup before write:** Always persist a lossless binary `.plist` backup of live state before calling `set_icon_state` (for both Apply and Restore).
4. **Widget safety:** Keep widget-bearing pages pinned to their original 1-based page indices, enforce `(cols * rows) - reservedWidgetSlots` as a hard Apply gate, and never emit intermediate empty `[]` pages before widget/non-empty pages.
5. **Dynamic metrics:** Never hardcode `4×6` / `4` / `3×3` / `15` — always read from `DeviceMetrics`.
6. **Local-only security:** Keep the HTTP bridge bound strictly to `127.0.0.1` with constant-time Bearer token auth (`?token=` allowed only on the two binary image GET routes).

## Pull Requests

1. Open an issue or describe your change clearly in the PR.
2. Include tests covering any bug fix or new Auto-Tidy behavior.
3. Confirm `pytest`, `cargo test`, `vitest`, and `tsc --noEmit` all pass.
