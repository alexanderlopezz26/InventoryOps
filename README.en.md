# InventoryOps — Local-First Inventory Ledger, Cycle Counting & Replenishment Planning

[![InventoryOps CI](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml/badge.svg)](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alexanderlopezz26/InventoryOps)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Platform: Windows x64](https://img.shields.io/badge/Portable-Windows%20x64-0078D6?logo=windows&logoColor=white)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)

**Idioma / Language:** [Español](README.md) · [English](README.en.md)

**InventoryOps** is a zero-dependency, local-first application built with **Node.js 24 LTS** and built-in **`node:sqlite`** to manage stock via an immutable ledger, reconcile warehouses, simulate replenishment scenarios, and optimize joint purchase orders under budget constraints. It ships with **full ES / EN internationalization**, SHA-256 verified backups, and a self-contained Windows x64 portable package.

---

## Key Capabilities

| Module | Description |
| --- | --- |
| **Immutable Stock Ledger** | Receipts, issues, adjustments, returns, and atomic transfers (`BEGIN IMMEDIATE`) in SQLite WAL with 3-decimal quantities and 2-decimal reference costs. |
| **Purchase Orders & Partial Receipts** | Multi-line purchase orders with partial deliveries keyed by unique delivery references and documented cancellation of remaining open balances. |
| **Version-Guarded Cycle Counting** | Physical warehouse/location reconciliation that detects concurrent stock movements and records audited variances. |
| **Analytics & Scenario Planning** | ABC classification, inventory turnover, safety stock, reorder point, `MA28` vs `Croston-SBA` forecast selection, demand (0–300%) and lead-time delay simulation, and exact joint-purchase budget optimization (2–12 SKUs). |
| **CSV Import & Fast Barcode Lookup** | Idempotent preview-and-confirm CSV imports (up to 1,000 products / 175 KB), HID barcode/SKU lookup (`GET /api/v1/lookup`), and formula-injection-safe CSV exports. |
| **Security, Roles & Backups** | Role-based access (`Admin`, `Operator`, `Viewer`), `scrypt` password hashing, CSRF tokens, strict CSP, and SHA-256 verified `backup`, `verify-backup`, and `restore` commands. |
| **Windows x64 Portable Build (ES / EN)** | Self-contained `InventoryOps-Portable-Windows-x64.zip` bundling Node.js 24.24.0 and a native WebView2 system-tray launcher (`InventoryOps.exe`). No installer or external runtime required. |

---

## Architecture

```mermaid
flowchart LR
    Launcher["Windows Tray Launcher\n(InventoryOps.exe + WebView2)"] --> App["app.mjs\n(HTTP Server, Auth, CSRF, /api/v1/)"]
    Browser["Web UI (ES/EN)\nHTML + CSS + client.js"] <--> App
    App --> Inv["inventory.mjs\nImmutable Ledger & Counts"]
    App --> Plan["planning.mjs & portfolio.mjs\nMA28/SBA & Budget Optimizer"]
    App --> Rep["reports.mjs\nABC, Turnover & Safe CSV"]
    App --> Bkp["backup.mjs\nSHA-256 Backup & Restore"]
    Inv & Plan & Rep & Bkp <--> DB[("SQLite WAL\n(node:sqlite)")]
```

```text
├── app.mjs            # Local HTTP server (127.0.0.1), scrypt auth, CSRF, and /api/v1/ endpoints
├── inventory.mjs      # Business rules, immutable ledger, transfers, receipts, and cycle counts
├── planning.mjs       # Scenario simulator, MA28 / Croston-SBA forecasts, and delay analysis
├── portfolio.mjs      # Joint purchase comparison and exact knapsack budget optimizer
├── reports.mjs        # ABC classification, turnover, safety stock, and safe CSV import/export
├── backup.mjs         # Online SQLite backup, SHA-256 verification, and safe restore
├── views.mjs / ui.mjs # Semantic HTML rendering and UI components
├── client.js / i18n.js# Progressive client enhancements and ES / EN translation catalog
├── launcher/          # Native Windows x64 system-tray launcher (InventoryOps.exe)
├── scripts/           # Windows portable builder, benchmarks, and UCI Online Retail evaluation
├── docs/              # Demand uncertainty study, UCI empirical evaluation, and offline architecture atlas
└── test/              # Automated node --test suite
```

See [ARCHITECTURE.md](ARCHITECTURE.md), the offline architecture atlas in [docs/arquitectura.html](docs/arquitectura.html), the demand uncertainty study in [docs/DEMAND_UNCERTAINTY.md](docs/DEMAND_UNCERTAINTY.md), and the UCI empirical benchmark in [docs/PRODUCT_RESEARCH_AND_FEATURES.md](docs/PRODUCT_RESEARCH_AND_FEATURES.md).

---

## Quick Start — Windows Portable (No Installation)

1. Download **`InventoryOps-Portable-Windows-x64.zip`** and its `.sha256` checksum from [GitHub Releases](https://github.com/alexanderlopezz26/InventoryOps/releases/latest).
2. Extract the full folder and run **`InventoryOps.exe`**.
3. Create the initial administrator account (password ≥ 14 characters) and optionally enable **Load synthetic data** to explore planning and purchasing flows.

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

Authenticated via session cookie (obtained via `POST /login` with exact `Origin` header). Paginated endpoints return `{ quantityScale, costScale, next, data }` (quantities ÷ 1,000; costs ÷ 100) with cursor pagination (`limit` 1–200, `after`).

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/lookup` | Fast SKU / barcode lookup (HID scanner compatible) |
| `GET` | `/api/v1/products` | Product catalog, attributes, reference costs, and minimums |
| `GET` | `/api/v1/stock` | Current balances by product and location |
| `GET` | `/api/v1/movements` | Immutable movement history for incremental sync |

---

## Empirical Forecast Evaluation (UCI Online Retail)

Strictly chronological out-of-sample evaluation across **200 real SKUs** from the public **UCI Online Retail** dataset (CC BY 4.0, 1,400 evaluation origins per horizon; reproducible via `scripts/eval-forecast-uci.mjs`):

| Horizon | Method | MAE (units) | RMSE (units) |
| --- | --- | ---: | ---: |
| **7 days** | 28-day moving average (`ma28`) | 88.09 | 179.36 |
| **7 days** | **InventoryOps (`MA28` vs `Croston-SBA`)** | **87.38** | **178.91** |
| **14 days** | 28-day moving average (`ma28`) | 151.73 | 297.94 |
| **14 days** | **InventoryOps (`MA28` vs `Croston-SBA`)** | **150.86** | **297.22** |

---

## Testing, CI & Technical Decisions

- **CI (`.github/workflows/ci.yml`)**: validates the Node.js 24 contract, JS/ESM and PowerShell syntax, full `npm test` suite, clean SQLite diagnostics, and Windows x64 portable smoke tests (40-cycle tray menu stress test + `--self-test`).
- **Key engineering choices**:
  - An **immutable stock ledger** preserves full movement auditability and prevents silent stock drift.
  - Separating **planning, purchase proposal, and receipt** lets operators test demand and budget trade-offs before mutating inventory.
  - **Zero npm dependencies**: built entirely on Node.js 24 standard library and embedded SQLite, minimizing supply-chain surface and simplifying portable packaging.
- **Web / Docker HTTPS deployment**: behind a TLS reverse proxy (Render, Koyeb, AWS ALB, or Nginx), set `INVENTORY_HOST=0.0.0.0`, `INVENTORYOPS_DEPLOYMENT_MODE=web`, `INVENTORYOPS_HTTPS_ONLY=1`, and `INVENTORYOPS_ALLOWED_HOSTS=<your-domain>` (supports `PORT`, dynamic `gzip` compression, `INVENTORYOPS_ADMIN_USER`/`PASSWORD` + `INVENTORYOPS_DEMO_MODE=1` auto-bootstrap, and `.github/workflows/deploy-web.yml`; defaults to `127.0.0.1` and `0` for local portable runs).

See [CHANGELOG.md](CHANGELOG.md) and [SECURITY.md](SECURITY.md). Released under the [MIT License](LICENSE).
