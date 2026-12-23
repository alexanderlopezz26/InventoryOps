# Empirical Forecast Evaluation & Feature Architecture — InventoryOps

This document summarizes the authorized public dataset manifest, out-of-sample forecasting benchmark (`MA28` vs `Croston-SBA`), and core operational capabilities implemented in **InventoryOps**.

---

## 1. Local-First Design Positioning

InventoryOps is built as a **zero-dependency, local-first** inventory ledger and replenishment simulator powered by Node.js 24 LTS and built-in `node:sqlite`:

| Dimension | Cloud-Only Inventory Suites | **InventoryOps (Local-First)** |
| --- | --- | --- |
| **Runtime & dependencies** | External hosted services / DB | **Single Node.js 24 process + SQLite WAL** (zero npm dependencies) |
| **Ledger integrity** | Mutable stock counters | **Immutable stock ledger** with `BEGIN IMMEDIATE` transactions and versioned cycle counts |
| **Replenishment analytics** | Basic min/max alerts | **ABC classification, turnover, safety stock, scenario simulation, and exact budget optimization** |
| **Data ownership** | Third-party cloud storage | **100% local SQLite** with online `backup`, `verify-backup`, and `restore` (SHA-256) |

---

## 2. Authorized Public Dataset & Out-of-Sample Forecast Evaluation

### Dataset Manifest

| Field | Value |
| --- | --- |
| **Name** | UCI Online Retail (ID 352) |
| **Source / DOI** | UCI Machine Learning Repository — `https://doi.org/10.24432/C5BW33` |
| **License** | **CC BY 4.0** (commercial use and derivatives permitted with attribution) |
| **Attribution** | Daqing Chen (2015), *Online Retail Dataset*, UCI Machine Learning Repository |
| **ZIP SHA-256** | `f5385cbb54bbebf7196389109c6b0621faab0c304e3702548165e71c84aede8b` |
| **Volume** | 23.7 MB ZIP · 541,909 transactions · 528,929 valid sales · 10,624 cancellations/returns · 3,818 unique SKUs · 275,180 daily records |
| **Storage** | Excluded from Git (`.cache/datasets/uci-online-retail/`). Reproducible via `python scripts/fetch-uci-retail.py` |

### Out-of-Sample Evaluation (`scripts/eval-forecast-uci.mjs`)

Strictly chronological rolling-origin evaluation (no data leakage) over **200 real SKUs** (100 continuous-demand and 100 intermittent-demand), **1,400 evaluation origins** per horizon (7 and 14 days):

| Horizon | Method | MAE (units) | RMSE (units) | Bias (units) |
| --- | --- | ---: | ---: | ---: |
| **7 days** | 28-day moving average (`ma28`) | 88.09 | 179.36 | -17.37 |
| **7 days** | **InventoryOps selector (`MA28` vs `Croston-SBA`)** | **87.38** | **178.91** | -17.62 |
| **7 days** | Exponential smoothing `SES(0.2)` | 93.62 | 194.46 | -29.71 |
| **7 days** | Exponential smoothing `SES(0.1)` | 86.89 | 179.79 | -22.38 |
| **7 days** | 3-way selector (`MA28 + SBA + SES`) | 90.64 | 183.80 | -16.28 |
| **14 days** | 28-day moving average (`ma28`) | 151.73 | 297.94 | -15.20 |
| **14 days** | **InventoryOps selector (`MA28` vs `Croston-SBA`)** | **150.86** | **297.22** | -14.78 |
| **14 days** | Exponential smoothing `SES(0.2)` | 182.43 | 392.37 | -9.18 |
| **14 days** | Exponential smoothing `SES(0.1)` | 161.19 | 320.39 | -7.64 |
| **14 days** | 3-way selector (`MA28 + SBA + SES`) | 160.13 | 314.12 | -6.14 |

**Evidence-based decision:** The `MA28` vs `Croston-SBA` selector outperforms `SES(0.1)`, `SES(0.2)`, and 3-way selection on 7-day RMSE and 14-day MAE/RMSE (especially on intermittent SKUs: MAE 74.95 vs 76.52 for MA28 and 82.21 for SES), keeping the model interpretable without unnecessary complexity.

---

## 3. Core Operational Capabilities

- **Fast Barcode / SKU Lookup (`GET /api/v1/lookup` + HID keyboard bar):** Instant product and stock lookup for `/movimientos` and `/conteos` without scrolling large dropdowns.
- **Location-Scoped Cycle Counting:** Open physical counts per warehouse/location with optimistic version guards to catch concurrent stock movements.
- **Partial Purchase Receipts & Multi-Item Orders:** Track partial deliveries with unique delivery references per line item and explicit cancellation of remaining balances.
- **Scenario & Joint-Budget Planning:** Simulate demand multipliers (0–300%), lead-time delays, capacity bounds, and exact knapsack budget comparisons across 2–12 SKUs.
- **Verified Backup & Restore:** Online SQLite backup with SHA-256 verification (`backup`, `verify-backup`, `restore`) and automatic session revocation on restore.
