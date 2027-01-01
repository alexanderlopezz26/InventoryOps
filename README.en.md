# InventoryOps — Local-First Inventory Operations & Procurement Intelligence

[![InventoryOps CI](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml/badge.svg)](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alexanderlopezz26/InventoryOps)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Platform: Windows x64](https://img.shields.io/badge/Portable-Windows%20x64-0078D6?logo=windows&logoColor=white)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)

**Idioma / Language:** [Español](README.md) · [English](README.en.md)

**InventoryOps** is a zero-dependency, local-first inventory operations and procurement intelligence platform built on **Node.js 24 LTS** and embedded **`node:sqlite`**. It is purpose-built for small warehouses, distributors, and independent operations that need traceable stock control, immutable ledger integrity, and smarter purchasing decisions without adopting a heavyweight ERP or mandatory cloud stack.

---

## Key Capabilities (v2.1)

| Module | Description |
| --- | --- |
| **Immutable Ledger & Traceability (v2)** | Atomic receipts, issues, returns, adjustments, and transfers (`BEGIN IMMEDIATE`) in SQLite WAL with **lots**, **serial numbers**, **manufacturing & expiration dates**, automatic **FEFO / FIFO** allocation, expiry alerts, and immutable sub-ledgers (`lot_ledger`, `serial_events`) linked to `operations` and `ledger`. Balances can never be edited without auditable movements. |
| **Unified Alerts Center & Grouped Nav** | 4-domain sidebar (*Operations, Procurement, Intelligence, System*) and **Unified Alerts Center (`/alertas`)** for 1-click triage of stockout risks, overdue POs, expiring/expired lots, overdue cycle counts, and pending approvals. |
| **Physical Warehouse Operations** | Structured locations with **zone, aisle, rack, position, type, and capacity** (`/almacenes`), **configurable cycle count policies** (ABC, category, location) with overdue tracking and lot-tracking signifiers (`/conteos`), and **order picking / preparation** with *scan-to-pick*, FEFO/FIFO guidance, and atomic dispatch. |
| **HID Barcode, GTIN, GS1-128 & SSCC-18** | Native keyboard-wedge (HID) scanner support across Movements, Counts, PO Receipts (*scan-to-receive*), and Picking (*scan-to-pick*), with a local **GTIN-8/12/13/14**, **SSCC-18 (`AI 00`)** Modulo-10 check-digit, and **GS1-128** AI parser (`/api/v1/parse-barcode`); progressive-enhancement camera scanning via native `BarcodeDetector` behind opt-in `INVENTORYOPS_ALLOW_CAMERA=1`. *(Basic local parser — not GS1-certified).* |
| **Procurement, Suppliers & Returns** | Supplier directory and scorecards (`/proveedores`), multi-supplier SKU catalog (`supplier_products`) with **prices, currencies, MOQ, pack multiples, lead times, lead-time variability ($\sigma_L$), and supply calendars**, receipt discrepancy/rejection tracking, **1-click supplier returns from POs**, and **side-by-side supplier comparison**. |
| **Advanced Demand Forecasting** | Strictly chronological, zero-leakage rolling-origin evaluation (`/pronostico`) with explicit model assumptions, comparing **Naive**, **Seasonal Naive (7d)**, **MA28**, **Croston-SBA**, and **SES ($\alpha=0.2$)** by category, **ADI / CV²** demand behavior, SKU, and horizon (7d/14d/28d), incorporating prediction intervals (`P50`/`P80`/`P95`) and lead-time variability ($\sigma_{LT}$). |
| **Optimized Procurement & Approval Inbox** | Multi-constraint optimizer (`/reposicion`) balancing **budget, MOQ, pack multiples, storage capacity, lead time, stockout risk, SKU priority, supplier selection, cost, and target service level**. Compares 4 policies and explains *how much, from whom, when, total cost, risk resolved, and binding constraints*. **Never auto-creates or transmits orders without explicit user authorization** in the approval inbox. |
| **Business Scenario Simulator** | Discrete day-by-day policy simulator (`/simulacion`) running on clearly labeled **real historical ledger demand** or **deterministic synthetic demand/supply scenarios**, measuring **stockouts, service level, average inventory, holding cost, purchases, unmet demand, immobilized stock, expired inventory, and committed capital** vs baseline policies. |
| **Transactional Integrations & Recovery** | Database-agnostic source & destination architecture (`/datos` and `POST /api/v1/integrations/import`): configurable column mapping, dry-run validation, duplicate detection, **single-transaction atomic imports**, idempotency keys, sync run logs (`integration_runs`), and **real failed-run retry/recovery** for **CSV**, **Excel-compatible multi-sheet SpreadsheetML (`.xls`)**, **REST API JSON v1**, **Odoo**, **ERPNext**, and **POS sales**. |
| **Security, Backups & Windows x64 Portable** | Roles (`Admin`, `Operator`, `Viewer`), `scrypt` auth, CSRF, strict CSP, automatic v1→v2 migration, SHA-256 verified backups (`backup`, `verify-backup`, `restore`), bilingual ES/EN UI with light/dark theme, and self-contained Windows x64 portable bundle with Node.js 24.24.0 + WebView2 (`InventoryOps.exe`). |

---

## Architecture

```mermaid
flowchart LR
    Launcher["Windows Tray Launcher\n(InventoryOps.exe + WebView2)"] --> App["app.mjs\n(HTTP Server, Auth, CSRF, /api/v1/)"]
    Browser["Control Center UI (ES/EN)\nviews.mjs + views-ops.mjs + client.js"] <--> App
    App --> Core["inventory.mjs + traceability.mjs\nImmutable Ledger, Lots (FEFO/FIFO) & Serials"]
    App --> Ops["warehouse.mjs + barcode.mjs + procurement.mjs\nPicking, Cycle Policies, GTIN/GS1-128 & Suppliers"]
    App --> Intel["forecasting.mjs + optimization.mjs + simulator.mjs\nChronological Eval, Multi-Constraint Optimizer & Sim"]
    App --> Plan["planning.mjs + portfolio.mjs + reports.mjs\nScenario Projection, A/B Budget & ABC"]
    App --> Bkp["backup.mjs\nSHA-256 Backup & v2 Integrity"]
    App --> Int["integrations.mjs (Decoupled)\nCSV, Excel XML, Odoo, ERPNext, POS"]
    Int -. "Repository Adapter" .-> Core
    Core & Ops & Intel & Plan & Bkp <--> DB[("SQLite WAL v2\n(node:sqlite)")]
```

```text
├── app.mjs              # Local HTTP server (127.0.0.1), scrypt auth, CSRF, exports, and /api/v1/ endpoints
├── inventory.mjs        # Business rules, v1→v2 migration, immutable ledger, and auditable mutations
├── traceability.mjs     # Lots, serials, FEFO/FIFO allocation, expiry alerts, and traceability chain
├── barcode.mjs          # Local GTIN-8/12/13/14 and GS1-128 AI parser for HID scanners (not GS1-certified)
├── warehouse.mjs        # Positions/capacity, cycle count policies, and order picking / preparation
├── procurement.mjs      # Multi-supplier catalog, MOQ, multiples, supply calendars, scorecards, and comparison
├── forecasting.mjs      # Chronological evaluation (Naive, Seasonal Naive, MA28, Croston-SBA, SES) & σ_LT uncertainty
├── optimization.mjs     # Multi-constraint procurement optimizer and approval inbox
├── simulator.mjs        # Discrete inventory policy simulator (clearly tagged historical vs synthetic data)
├── integrations.mjs     # Decoupled connectors (CSV, Excel XML, REST, Odoo, ERPNext, POS) and sync run logs
├── planning.mjs / portfolio.mjs / reports.mjs / backup.mjs
├── views.mjs / views-ops.mjs / ui.mjs / client.js / i18n.js / style.css
├── launcher/            # Native Windows x64 system-tray launcher (InventoryOps.exe)
├── scripts/             # Windows portable builder, benchmarks, and UCI Online Retail evaluation
├── docs/                # SQLite concurrency & scaling analysis, demand uncertainty, and UCI benchmark
└── test/                # Automated node --test suite (43 tests)
```

See [ARCHITECTURE.md](ARCHITECTURE.md), the SQLite concurrency & multi-user scaling analysis in [docs/SQLITE_CONCURRENCY_AND_SCALING.md](docs/SQLITE_CONCURRENCY_AND_SCALING.md), the offline architecture atlas in [docs/arquitectura.html](docs/arquitectura.html), the demand uncertainty study in [docs/DEMAND_UNCERTAINTY.md](docs/DEMAND_UNCERTAINTY.md), and the UCI empirical benchmark in [docs/PRODUCT_RESEARCH_AND_FEATURES.md](docs/PRODUCT_RESEARCH_AND_FEATURES.md).

---

## Quick Start — Windows Portable (No Installation)

1. Download **`InventoryOps-Portable-Windows-x64.zip`** and its `.sha256` checksum from [GitHub Releases](https://github.com/alexanderlopezz26/InventoryOps/releases/latest).
2. Extract the full folder and run **`InventoryOps.exe`**.
3. Create the initial administrator account (password ≥ 14 characters) and optionally load the operational demo catalog to explore FEFO/serial traceability, picking, supplier comparison, forecasting, and policy simulation.

---

## Quick Start — Development from Source

Requires only **Node.js 24 LTS** (`>=24.22.3 <25`) — no `npm install` or build step:

```powershell
node --version
npm test
npm start
```

Open `http://127.0.0.1:4310`. To use an isolated database or custom port:

```powershell
$env:INVENTORY_DB = 'data/practice.sqlite'
$env:INVENTORY_PORT = '4311'
npm start
```

### Verified Backup & Restore

```powershell
node --disable-warning=ExperimentalWarning app.mjs backup data/backup-01.sqlite
node --disable-warning=ExperimentalWarning app.mjs verify-backup data/backup-01.sqlite
node --disable-warning=ExperimentalWarning app.mjs restore data/backup-01.sqlite data/restored-01.sqlite
```

---

## Local REST API (`/api/v1/`)

Authenticated via session cookie (obtained via `POST /login` with exact `Origin` header).

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/lookup` | Fast SKU / barcode lookup |
| `GET` | `/api/v1/parse-barcode` | GTIN / GS1-128 / SSCC-18 AI parsing (lot, expiry, mfg date, serial, qty) and catalog match |
| `GET` | `/api/v1/products` | Product catalog, traceability mode, costs, priority, and service level |
| `GET` | `/api/v1/stock` | Current balances by product and location |
| `GET` | `/api/v1/lots` | Active lot balances with manufacturing and expiration dates |
| `GET` | `/api/v1/expiring` | Expired and soon-to-expire lot alerts (`days=30`) |
| `GET` | `/api/v1/movements` | Immutable movement history for incremental sync |
| `GET` | `/api/v1/orders` | Cursor-paginated purchase orders |
| `GET` | `/api/v1/suppliers` | Supplier scorecards (OTIF %, fill rate %, observed lead time, discrepancies) |
| `GET` | `/api/v1/replenishment` | Explainable purchase recommendations under policy and constraints |
| `GET` | `/api/v1/forecast` | Chronological multi-model forecast evaluation by horizon |
| `GET` | `/api/v1/simulation` | Business policy simulation KPI comparison |
| `GET` | `/api/v1/sku-series` | Per-SKU daily outbound series for interactive charts |
| `GET` | `/api/v1/integrations/runs` | Sync run audit history and recovery status |
| `POST` | `/api/v1/integrations/import` | Authenticated JSON import with `dryRun`, mapping, deduplication, atomic commit, and `idempotencyKey` |
| `POST` | `/api/v1/integrations/retry` | Atomic retry and recovery of a failed integration run by `runId` |

---

## Empirical Forecast Evaluation (UCI Online Retail)

Strictly chronological out-of-sample evaluation (zero lookahead leakage) across **200 real SKUs** from the public **UCI Online Retail** dataset (CC BY 4.0, 1,400 origins per horizon; reproducible via `scripts/eval-forecast-uci.mjs`):

| Horizon | Naive MAE | Seasonal Naive (7d) MAE | MA28 MAE | Croston-SBA MAE | SES (α=0.2) MAE | Parsimonious Selector MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **7 days** | 171.86 | 98.77 | 88.09 | **85.02** | 93.62 | 88.68 |
| **14 days** | 342.31 | 199.69 | **151.73** | 153.53 | 182.43 | 157.86 |
| **28 days** | 667.36 | 387.76 | **264.83** | 269.03 | 349.01 | 266.92 |

Opaque ML is intentionally omitted because transparent statistical policies outperform higher-variance alternatives on real-world erratic/lumpy retail demand without external covariates.

---

## Testing, CI & Technical Decisions

- **Automated test suite (`npm test`)**: **44 tests** verifying ledger & lot/serial sub-ledger immutability, FEFO/FIFO allocation, v1→v2 migration, HTTP concurrency (50 simultaneous FEFO withdrawals, receipts, transfers) and multi-thread SQLite WAL contention, GTIN/GS1-128/SSCC-18 parsing, picking, supplier comparisons, chronological forecasting, optimization, transactional connectors with retry/recovery, simulation, security, and backup/restore verification.
- **CI (`.github/workflows/ci.yml`)**: validates the Node.js 24 contract, JS/ESM and PowerShell syntax, full test suite with coverage, clean SQLite diagnostics, and Windows x64 portable smoke tests.
- **Web / Docker HTTPS deployment**: behind a TLS reverse proxy, set `INVENTORY_HOST=0.0.0.0`, `INVENTORYOPS_DEPLOYMENT_MODE=web`, `INVENTORYOPS_HTTPS_ONLY=1`, and `INVENTORYOPS_ALLOWED_HOSTS=<your-domain>` (keeps `127.0.0.1` and `camera=()` by default for local portable runs; camera capture is opt-in via `INVENTORYOPS_ALLOW_CAMERA=1`).

See [CHANGELOG.md](CHANGELOG.md) and [SECURITY.md](SECURITY.md). Released under the [MIT License](LICENSE).
