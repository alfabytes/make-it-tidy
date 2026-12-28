<p align="center">
  <img src="docs/assets/icon.png" width="128" height="128" alt="Make It Tidy app icon" />
</p>

<h1 align="center">Make It Tidy</h1>

<p align="center">
  <b>A free, open-source macOS app to visually organize and auto-folder your iPhone Home Screen.</b><br />
  Sort and folder apps by category, dominant icon color, rainbow gradient, or A–Z — over USB or Wi-Fi.<br />
  No jailbreak · No Developer Mode · No account · No telemetry.
</p>

<p align="center">
  <a href="https://github.com/alfabytes/make-it-tidy/actions/workflows/ci.yml"><img src="https://github.com/alfabytes/make-it-tidy/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-macOS-000000?logo=apple&logoColor=white" alt="macOS" />
  <img src="https://img.shields.io/badge/built%20with-Tauri%20v2%20%2B%20Python-0ea5e9" alt="Tauri v2 + Python" />
</p>

<p align="center">
  <img src="docs/assets/preview.png" alt="Make It Tidy macOS app showing a real iPhone Home Screen organized into clean category folders with locked widget pages and Apple default apps preserved" width="100%" />
</p>

---

Dragging 150+ app icons one by one on a phone screen while folders jump to the next page is painful. **Make It Tidy** mirrors your iPhone's real pages, folders, icons, and Dock onto your Mac, lets you auto-folder everything in one click (while keeping Apple stock apps and Home Screen widgets untouched), fine-tune with drag-and-drop, and safely sync back to your phone.

Nothing touches your iPhone until you click **Apply**, and every write saves a lossless binary `.plist` backup first, verifies the result via readback, and gives you 1-click rollback if anything diverges.

## Features

- **6 Auto-Tidy modes (non-destructive preview with `⌘Z` Undo):**
  - **Category** — groups apps by App Store genre (free Apple iTunes Lookup API, cached locally with storefront fallback) and merges duplicate folders automatically.
  - **Color (Folders)** — groups apps into perceptual color folders (`Red`, `Orange`, `Yellow`, `Green`, `Teal`, `Blue`, `Purple`, `Pink`, `Multicolor`, `White & Light`, `Black & Dark`), ignoring white/dark icon padding when a vivid accent logo is present.
  - **Color (Rainbow)** — arranges apps into a smooth hue gradient across your pages.
  - **Alphabetical** — flat A–Z or letter-range folders (`A–F`, `G–M`, `N–S`, `T–Z`, `#`).
  - **Apple vs. Third-Party** — separates Apple stock apps from downloaded apps.
  - **Loose Apps Only** — keeps your existing folders intact (optionally merging duplicates) and files loose apps into matching folders.
- **Guardrails:**
  - **Skip Apple default apps** (on by default) — keeps stock Apple apps and Apple-only folders pinned right where they are while tidying only your downloaded apps.
  - **Lock Dock**, **Lock Page 1**, and **Lock Widget Pages** — protects pinned pages from both Auto-Tidy and accidental manual drags.
  - **Widget slot budgets** — infers widget-occupied slots on non-final pages, lets you set widget slots manually per page, and pins widget-bearing pages to their original page numbers.
- **Visual Home Screen editor:**
  - Real app PNG icons, clean icon-free ambient wallpaper extracted from your phone's Home Screen wallpaper, drag-and-drop across pages/folders/Dock, paginated `3×3` glassmorphic folder popovers (inline rename, Sort A–Z, Merge, Dissolve), `⌘-click`/`⇧-click`/marquee multi-select, and an Apps inspector for inline category/color overrides.
- **Safe by design:**
  - Automatic permanent `initial` binary `.plist` backup on first pull plus rolling `pre-apply` snapshots (up to 50) under `~/Library/Application Support/MakeItTidy/`.
  - Live-drift reconciliation before Apply/Restore (if you installed or deleted apps since a backup was taken, uninstalled apps are dropped and newly installed apps are preserved).
  - App Library warning when installed user apps are hidden from the Home Screen.
  - Localhost-only (`127.0.0.1`) ephemeral port with a per-launch random Bearer token; zero external accounts or analytics.

## Requirements

- **macOS** (tested on Apple Silicon, macOS + iOS 27.2.1; works on modern non-jailbroken iOS over USB or Wi-Fi after tapping **Trust This Computer** once over USB).
- **[uv](https://docs.astral.sh/uv/)** (Python 3.12+ managed automatically)
- **Node.js** 20+ and **npm**
- **Rust** toolchain (`cargo`) for building the Tauri v2 macOS shell

## Quick Start

```bash
git clone https://github.com/alfabytes/make-it-tidy.git
cd make-it-tidy

# Install frontend and Python bridge dependencies
npm install
uv sync --project bridge --all-extras

# Run in development mode
npm run tauri dev
```

To build a standalone macOS `.app` bundle:

```bash
npm run tauri build -- --bundles app
open "src-tauri/target/release/bundle/macos/Make It Tidy.app"
```

Plug in your iPhone via USB, unlock it, and tap **Trust This Computer** if prompted (Wi-Fi sync also works automatically once trusted).

## Architecture

```
React 19 + TypeScript + Vite (macOS WebKit / Tauri v2)
        │  localhost HTTP/JSON (127.0.0.1:<port>, random Bearer token)
        ▼
Thin Rust Tauri Shell (spawns/supervises bridge, stdin-EOF + process-group cleanup)
        │
        ▼
Python Bridge (`bridge/make_it_tidy`, managed by `uv`)
  ├── pymobiledevice3 (usbmux, SpringBoardServices, InstallationProxy)
  ├── Lossless plist parser/serializer, hard validator & drift reconciler
  ├── Category resolver (overrides → Apple map → batched iTunes Lookup cache)
  ├── Perceptual color extractor & clean ambient wallpaper extractor (Pillow)
  └── Deterministic Auto-Tidy engine + binary `.plist` backup store
```

## Development & Tests

Run all three test suites:

```bash
# Python bridge (models, validation, reconciliation, categories, colors, Auto-Tidy, device, HTTP server)
uv run --project bridge pytest bridge/tests/ -v

# Rust Tauri bridge supervisor
cargo test --manifest-path src-tauri/Cargo.toml

# Frontend (editor reducer, diff engine, BridgeClient, UI components)
npx vitest run && npx tsc --noEmit
```

## Known Limitations

- **Widgets are invisible to SpringBoard's layout API:** iOS omits widgets from `getIconState`. Make It Tidy infers reserved widget slots on non-final pages automatically and provides a per-page **Widgets** stepper for final-page widgets.
- **Packed grid layout:** `com.apple.springboardservices` uses packed icon arrays rather than iOS 18+ arbitrary free-form blank XY coordinates.
- **macOS first:** Currently built and tested for macOS; the Tauri + Python architecture can be extended to Windows/Linux later.

## Contributing & Security

- See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, test expectations, and SpringBoard safety invariants.
- See [SECURITY.md](SECURITY.md) for the local trust model and reporting security issues.

## Credits

- iPhone USB/Wi-Fi communication is powered by [pymobiledevice3](https://github.com/doronz88/pymobiledevice3).
- Desktop shell powered by [Tauri v2](https://v2.tauri.app/).
- App Store genre resolution uses Apple's public iTunes Lookup API.
- Inspired by [Icon Mosaic](https://iconmosaicapp.com/) and [IconShuffle](https://github.com/YakupEmreYerli/IconShuffle).

## License

[MIT](LICENSE). Note that Make It Tidy invokes [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) (licensed GPL-3.0-or-later) via a local `uv` environment; if you bundle and redistribute both together as a single combined distribution, GPL-3.0-or-later terms apply to that combined distribution.
