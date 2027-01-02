# Changelog

All notable changes to **InventoryOps** are documented in this file. Prebuilt Windows x64 portable archives are published under [GitHub Releases](https://github.com/alexanderlopezz26/InventoryOps/releases).

## v2.1.1 — 2027-01-01

### Fixed & Hardened
- **Remote Rate-Limiting & Consistent HTTPS Security Headers (`app.mjs`)**: scoped `/login` and `/setup` rate-limit buckets by `CF-Connecting-IP` when accessed through a verified Cloudflare Tunnel (`isRemote`), preserved the `Secure` cookie attribute on self password/status invalidations under `INVENTORYOPS_HTTPS_ONLY=1`, and ensured HSTS and `Permissions-Policy` headers are emitted consistently across remote-gate, preference, and error responses.
- **Complete ES/EN UI & API Error Internationalization (`i18n.js`)**: added 49 missing English translations covering v2.1 operational views (alerts, forecast assumptions, integrations, suppliers, cycle counts, setup) and authenticated integration `InputError` responses.
- **Supply Chain & Packaging Hygiene (`.github/workflows/release.yml`, `scripts/build_portable_windows.ps1`, `SECURITY.md`)**: added CycloneDX 1.5 SBOM generation (`InventoryOps-sbom.cdx.json`) and GitHub Actions build provenance attestation (`actions/attest-build-provenance@v2`) to the release pipeline, documented Windows SmartScreen / SHA-256 verification in `README-PORTABLE.txt`, and updated `SECURITY.md` supported version to `2.1.x`.

## v2.1.0 — 2027-01-01

### Added & Improved
- **GS1-128 SSCC-18 (`AI 00`) & Operational Scan Flows (`barcode.mjs`, `client.js`, `views.mjs`, `views-ops.mjs`)**: added Modulo-10 `validateSscc()` and `AI (00)` parsing (both combined GS1-128 pallet labels and standalone 18-digit SSCC), wired *scan-to-receive* directly into PO receipts (`/compras`) and *scan-to-pick* into warehouse pick orders (`/almacenes`), and preserved explicit non-GS1-certified disclosure.
- **Transactional Integrations, Real Retry/Recovery & REST Write API (`integrations.mjs`, `app.mjs`, `inventory.mjs`)**: wrapped POS sales batch commits in a single enclosing atomic SQLite transaction (eliminating partial commits on stock errors), persisted retry payloads/mappings on failed runs, wired `POST /integration-retry` in `/datos`, and exposed authenticated JSON endpoints `POST /api/v1/integrations/import` (with `dryRun` and `idempotencyKey`), `POST /api/v1/integrations/retry`, and `GET /api/v1/integrations/runs`.
- **Unified Alerts Center & 4-Domain Navigation (`views.mjs`, `views-ops.mjs`, `style.css`, `i18n.js`)**: redesigned the 16-link flat sidebar into 4 scannable operational domains (*Operations, Procurement, Intelligence, System*) with live alert count badge; added `/alertas` for 1-click triage of stockout risks, overdue POs, expiring/expired lots, overdue cycle counts, and pending approvals; added 1-click supplier returns (`return_out`) on received POs; added lot-tracking signifiers in batch counts; added explicit statistical assumptions panel on `/pronostico`; and added actionable empty-state CTAs on `/reposicion` and `/alertas`.
- **Verification**: expanded automated test suite to **44 tests** (92.93% line coverage) and verified responsive layout across 360px–1440px in light & dark modes via Playwright.

## v2.0.0 — 2026-12-27

### Added
- **Stock Traceability (`traceability.mjs`, SQLite schema v2 + automatic lossless v1→v2 migration)**: lot tracking, serial numbers, manufacturing and expiration dates, automatic FEFO/FIFO outbound allocation, expired-lot blocking on normal outbound (while permitting write-offs via `adjust_out`), expiry alerts, and immutable `lot_ledger` and `serial_events` sub-ledgers verified by `backup.mjs`.
- **Warehouse Operations & Barcode Intelligence (`warehouse.mjs`, `barcode.mjs`)**: structured locations (zone, aisle, rack, position, type, capacity), configurable cycle count policies with overdue detection, order preparation and picking with FEFO/FIFO lot guidance and atomic dispatch, plus a basic local GTIN-8/12/13/14 and GS1-128 AI parser (`/api/v1/parse-barcode`) for HID keyboard-wedge scanners and progressive-enhancement camera support (`BarcodeDetector`, opt-in via `INVENTORYOPS_ALLOW_CAMERA=1`).
- **Procurement & Multi-Supplier Intelligence (`procurement.mjs`)**: multi-supplier SKU catalog (`supplier_products`) supporting unit prices, ISO currencies, MOQ, pack multiples, lead time, lead-time variability ($\sigma_L$), and order/delivery calendars; receipt discrepancy/rejection tracking; supplier OTIF/fill-rate scorecards; and side-by-side supplier comparison.
- **Advanced Chronological Demand Forecasting (`forecasting.mjs`)**: strict zero-leakage rolling-origin evaluation comparing Naive, Seasonal Naive (7d), MA28, Croston-SBA, and SES ($\alpha=0.2$) across categories, ADI/CV² demand behavior classes, SKUs, and horizons (7d/14d/28d), with prediction intervals (`P50`/`P80`/`P95`) and combined demand + lead-time variability safety stock ($\sigma_{LT}$).
- **Multi-Constraint Procurement Optimizer & Replenishment Inbox (`optimization.mjs`)**: optimizes purchases across budget, storage capacity, MOQ, pack multiples, lead time, stockout risk, SKU priority, supplier selection, cost, and service level; compares 4 policies; explains every recommendation; and enforces an explicit human approval workflow (`replenishment_approvals`) so POs are never auto-generated without authorization.
- **Decoupled Integrations Architecture (`integrations.mjs`)**: repository-adapter-isolated connectors with custom column mapping, dry-run validation, duplicate detection, sync run logging (`integration_runs`), and recovery for CSV, multi-sheet Excel SpreadsheetML (`.xls`), REST API v1, Odoo, ERPNext, and POS sales.
- **Task-Oriented Control Center & Business Scenario Simulator (`views-ops.mjs`, `simulator.mjs`)**: dedicated operational views (`/reposicion`, `/almacenes`, `/proveedores`, `/pronostico`, `/simulacion`), action-first dashboard strip, and a discrete policy simulator comparing 4 policies on clearly labeled historical or synthetic datasets across 9 business KPIs (stockouts, service level, average inventory, holding cost, purchases, unmet demand, immobilized stock, expired inventory, and committed capital).
- **Documentation & Tests**: added `docs/SQLITE_CONCURRENCY_AND_SCALING.md` documenting SQLite WAL concurrency limits and a non-destructive centralized scaling path, updated UCI Online Retail multi-model benchmark (`scripts/eval-forecast-uci.mjs`), updated Windows portable build payload, and expanded automated test suite to 43 tests covering integrity, v1→v2 migration, concurrency, and E2E flows.

## v1.7.1 — 2026-12-26

### Security
- Protected `/__ui_preferences` behind the remote cryptographic gate when accessed over Cloudflare Tunnel, and replaced fixed `.tmp` filenames in `writeUiPrefs` with unique random temporary files.
- Scoped rate-limit buckets by action (`remote_auth` vs `login`) and `CF-Connecting-IP` on verified remote tunnel requests with bounded pruning (max 1024 entries), plus bounded expiry eviction on `remoteSessions` (max 256 sessions).
- Hardened `Dockerfile` with `.dockerignore`, non-root `USER node`, `INVENTORY_HOST=0.0.0.0`, `INVENTORYOPS_DEPLOYMENT_MODE=web`, and aligned `EXPOSE 4310`.
- Standardized `INVENTORYOPS_HTTPS_ONLY=1` (`308` HTTP→HTTPS redirect, HSTS preload, mandatory `Secure` session cookies, `Permissions-Policy`, `Cross-Origin-Opener-Policy`), added `INVENTORYOPS_ALLOWED_HOSTS` / `RENDER_EXTERNAL_HOSTNAME`, `INVENTORY_HOST`, and `PORT` environment variable support.
- Added dynamic `gzip` compression for HTML/JSON responses ≥ 2 KB, idempotent `bootstrapWebAdmin` (`INVENTORYOPS_ADMIN_USER`/`PASSWORD` + `INVENTORYOPS_DEMO_MODE=1`), form submit loading feedback & skeleton shimmer CSS, Node test coverage in CI, and optional `.github/workflows/deploy-web.yml`.
- Added `/api/v1/sku-series?product=<id>` API endpoint and interactive per-SKU selector on the SVG demand chart in `/analisis` for reload-free SKU inspection.
- Added opt-in 1-click Demo Operator sign-in (`INVENTORYOPS_DEMO_MODE=1`, `POST /demo-login` restricted to non-admin `operator` role), public sandbox notice, and collapsible 3-step quick-start guide on the login screen.
- Redesigned sidebar and login appearance controls with a 3-state segmented control (System / Light / Dark) and circular `document.startViewTransition()` clip-path reveal (eliminating truncated theme dropdown text), balanced dashboard panel alignment, and streamlined mobile navigation into a compact horizontal pill strip.

## v1.7.0 — 2026-12-26

### Performance
- Materialized live stock balances into `stock_current` maintained via an `AFTER INSERT ON ledger` trigger (auto-migrated for existing `user_version=1` databases), turning `VIEW stock` from a full-table ledger scan into an $O(1)$ lookup.
- Eliminated the 72-query N+1 loop in `loadPortfolio()` by batching `analyze()`, first-movement, and pending-order queries across all selected SKUs.
- Added `WeakMap` prepared-statement caching (`StatementSync`), WAL `PRAGMA synchronous=NORMAL` + memory temp store, $O(1)$-invalidated `analyze()` caching, and $O(N)$ prefix-sum + incremental Croston-SBA rolling-origin forecasting.
- Added precompressed `gzip` static assets with SHA-256 `ETag`, `304 Not Modified`, and `Cache-Control: public, max-age=3600`.

### Added / Improved
- Replaced rotated `<meter>` bars with an interactive responsive SVG demand chart with average reference line and hover tooltips.
- Eliminated theme FOUC via synchronous `/theme-init.js` (strict CSP `script-src 'self'`), added cross-document CSS View Transitions, and added `Dockerfile` for multi-environment deployment.
- Synced `package.json` to `1.7.0`, cleaned stale tool references from `docs/arquitectura.html`, and removed obsolete `scripts/package-release.ps1`.

## v1.6.1 — 2026-12-23

### Added
- MIT `LICENSE`, `SECURITY.md`, `.gitattributes`, and automated tag-triggered Windows x64 portable release workflow (`.github/workflows/release.yml`).
- Explicit build-time guard in `scripts/build_portable_windows.ps1` preventing internal development documents or `.github` metadata from entering the portable payload.
- Bilingual `README.md` (Spanish) and `README.en.md` (English) with Mermaid architecture diagram, verified `/api/v1/` endpoints, and UCI Online Retail empirical forecasting metrics.

### Improved
- Updated `actions/upload-artifact` to `v7` in CI and standardized `docs/PRODUCT_RESEARCH_AND_FEATURES.md` in neutral technical English.

## v1.6.0 — 2026-12-23

### Added / Improved
- Full ES / EN internationalization across the web interface, reports, and native Windows tray launcher (`InventoryOps.exe`), with custom icon and dark/light theme support.

## v1.5.0 — 2026-12-17

### Added / Improved
- Self-contained Windows x64 portable distribution (`InventoryOps-Portable-Windows-x64.zip`) bundling Node.js 24 LTS with built-in `node:sqlite`, zero npm dependencies, and native WebView2 tray launcher.
- Real-world operations: fast barcode/SKU HID lookup (`/api/v1/lookup`), location-scoped cycle counting, consolidated multi-item purchase orders, and UCI Online Retail out-of-sample forecast evaluation (`MA28` vs `Croston-SBA`).
