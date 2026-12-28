# Security Policy

## Local Security Model

Make It Tidy runs entirely on your local machine:

- **Loopback only:** The Python bridge binds strictly to `127.0.0.1` on an OS-assigned ephemeral port (`0`).
- **Per-session authentication:** Every launch generates a random 256-bit hex Bearer token passed over stdout to the Tauri parent shell and verified with constant-time `hmac.compare_digest`.
- **Asset route scoping:** Query-string authentication (`?token=`) is restricted solely to the two read-only binary image `GET` endpoints (`/icons/{item_id}` and `/wallpaper`); all JSON and mutating endpoints require the `Authorization: Bearer` header.
- **CORS & CSP:** Bridge CORS allows only localhost and Tauri origins; Tauri CSP restricts `connect-src` and `img-src` to `'self'` and `http://127.0.0.1:*`.
- **Path containment:** Device UDIDs and backup IDs are validated against strict filename allowlists and resolved path containment checks.
- **No accounts or telemetry:** Your Home Screen layouts, icons, and backups stay in `~/Library/Application Support/MakeItTidy/`. The only external network call is Apple's public iTunes Lookup API (`itunes.apple.com/lookup`) to resolve App Store category names by bundle ID.

## Reporting a Vulnerability

If you discover a security issue (such as auth bypass, path traversal, or unintended device mutation), please report it privately via GitHub Security Advisories on this repository rather than opening a public issue.
