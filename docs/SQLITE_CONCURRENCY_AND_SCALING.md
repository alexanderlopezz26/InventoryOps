# SQLite Concurrency Limits, Local-First Guarantees & Multi-User Scaling Path

## 1. Why InventoryOps Remains Local-First on SQLite (`node:sqlite`)

InventoryOps targets small warehouses, independent distributors, and field operations that need strong inventory traceability, immutable movement accounting, and procurement intelligence **without operating a dedicated database server or cloud ERP**.

Core local-first guarantees preserved in v2:
- **Zero external npm dependencies & zero database daemon**: runs on Node.js 24 LTS built-in `node:sqlite` + Windows WebView2 portable launcher.
- **Immutable accounting**: `operations`, `ledger`, `lot_ledger`, and `serial_events` enforce `BEFORE UPDATE` and `BEFORE DELETE` abort triggers in SQLite.
- **ACID atomicity**: every state transition (including FEFO lot consumption, serial transfers, pick dispatches, batch cycle counts, and PO receipts) executes inside `BEGIN IMMEDIATE` transactions with `PRAGMA foreign_keys=ON` and `STRICT` tables.
- **Offline verifiable backups**: online SQLite `backup()` + SHA-256 digest + full ledger/lot/transfer/order reconciliation via `app.mjs verify-backup` and `app.mjs restore`.

---

## 2. Empirical SQLite WAL Concurrency Characteristics & Limits

SQLite in **Write-Ahead Logging (`PRAGMA journal_mode=WAL`)** mode supports high read concurrency alongside serialized single-writer commits:

| Dimension | Practical Behavior in InventoryOps | Operational Bound |
| --- | --- | --- |
| **Concurrent Readers** | Readers never block writers and writers never block readers; materialized `stock_current` and `lot_stock_current` tables keep balance lookups $O(1)$. | Scales cleanly to dozens of concurrent read dashboards / API consumers on one host. |
| **Concurrent Writers** | Only **one** `BEGIN IMMEDIATE` write transaction executes at a time; concurrent writers wait up to `PRAGMA busy_timeout=5000` (5 s) before returning `SQLITE_BUSY` (`HTTP 503`). | Verified with 50 concurrent HTTP FEFO withdrawals and multi-thread `worker_threads` WAL contention tests (`test/real-world-ops.test.mjs`, `test/v2-http-e2e.test.mjs`). Ideal for ~1–15 concurrent operators on a single warehouse node. |
| **Network Filesystems (SMB/NFS)** | SQLite WAL relies on POSIX/Win32 shared-memory (`-shm`) locking that is **unsafe** across SMB/NFS network shares. | **Hard constraint**: the `.sqlite` file MUST reside on local disk (e.g. `%LOCALAPPDATA%\InventoryOps`), never on a shared network drive or synced OneDrive/Dropbox folder while running. |
| **Write-Heavy Multi-Site Scale** | Sustained high-frequency writes (>100 write tx/sec) across geographically distributed warehouses or >25 simultaneous pickers/scanners will accumulate lock contention and WAL checkpoint latency. | Exceeds single-node local-first scope; triggers the separate centralized architecture path below. |

---

## 3. Proposed Architecture for Future Centralized Multi-User Mode (Separate, Non-Destructive)

If an organization outgrows single-node local-first operation, InventoryOps should **not** force-replace local SQLite mode. Instead, a separate centralized tier can reuse the exact same domain modules (`forecasting.mjs`, `optimization.mjs`, `simulator.mjs`, `barcode.mjs`, `integrations.mjs`):

```mermaid
flowchart LR
    Local["Local-First Node\n(SQLite WAL + Portable Windows)"] -. "Verified Snapshot / Export" .-> Migrator["Migration & Reconciliation CLI\n(Verifies SHA-256 + Ledger Invariants)"]
    Migrator --> CentralDB[("Centralized Relational Store\n(PostgreSQL + Row-Level Locks)")]
    Clients["Warehouse Scanners / Web Browsers\n(TLS 1.3 + RBAC)"] --> API["Stateless Node.js 24 App Tier\n(Shared Repository Interface)"]
    API <--> CentralDB
```

**Mandatory migration invariants for any centralized rollout:**
1. **Verified source snapshot**: export via `app.mjs backup` and pass `validate(db)` (`integrity_check`, `foreign_key_check`, running `ledger` balance sum, `lot_ledger` reconciliation, `transfer` zero-sum check, and `order_lines.received` match).
2. **ID & Audit preservation**: preserve `operations.id`, `operations.request` idempotency keys, `ledger.id`, `lot_ledger.id`, and `serial_events.id` without rewriting history.
3. **Post-migration reconciliation gate**: run automated parity checks comparing per-`(product, location)` balances, per-`(product, location, lot)` balances, open PO pending quantities, and active serial counts between the SQLite snapshot and target DB before switching traffic.
4. **Local-first continuity**: keep the standalone SQLite runtime and portable Windows distribution independently maintainable for single-warehouse or offline-capable deployments.

---

## 4. Barcode Capture Evaluation: HID Scanners vs Camera & GS1-128 Scope

- **Primary (recommended): Keyboard-wedge (HID) 1D/2D scanners**. Require zero browser permissions, work inside WebView2 and standard browsers offline, and feed directly into `[data-scan-input]` with `Enter` auto-submission.
- **GTIN & GS1-128 AI parsing (`barcode.mjs`)**: validates GTIN-8/12/13/14 Modulo-10 check digits and parses common GS1-128 Application Identifiers — `(01)`/`(02)` GTIN, `(10)` Lot/Batch, `(11)`/`(13)` Mfg date, `(15)`/`(17)` Expiry date (including `DD=00` end-of-month rule), `(21)` Serial, and `(30)`/`(37)` Quantity — in both parenthesized and raw FNC1 (`\x1d` / `]C1`) formats.
  - **Disclaimer**: This is a lightweight local parser for operational speed and **does not constitute official GS1 certification**.
- **Camera capture alternative**: InventoryOps includes progressive-enhancement support for the browser-native `BarcodeDetector` API (zero external JS libraries/CDN). By default, `Permissions-Policy` remains hardened (`camera=()`). Operators who explicitly want camera scanning over HTTPS/localhost can enable `INVENTORYOPS_ALLOW_CAMERA=1` (`camera=(self)`), with automatic fallback to HID or manual input when unsupported or denied.

---

## 5. Chronological Forecast Benchmark (UCI Online Retail — Zero Leakage)

Evaluated with `scripts/eval-forecast-uci.mjs` on **200 real SKUs** (30 erratic, 170 lumpy; 1,400 rolling origins per horizon) from the public UCI Online Retail dataset (CC BY 4.0):

| Horizon | Naive MAE | Seasonal Naive (7d) MAE | MA28 MAE | Croston-SBA MAE | SES (α=0.2) MAE | Parsimonious Selector MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **7 days** | 171.86 | 98.77 | 88.09 | **85.02** | 93.62 | 88.68 |
| **14 days** | 342.31 | 199.69 | **151.73** | 153.53 | 182.43 | 157.86 |
| **28 days** | 667.36 | 387.76 | **264.83** | 269.03 | 349.01 | 266.92 |

**Empirical takeaway:** On noisy real-world erratic/lumpy demand without external promotional/pricing covariates, `MA28` and `Croston-SBA` consistently beat Naive, Seasonal Naive, and SES, while `Seasonal Naive` dominates strictly weekly-seasonal patterns (verified in unit tests with MAE = 0 on 3-day horizons). Therefore, InventoryOps retains transparent statistical methods with rolling-origin selection and empirical lead-time uncertainty ($\sigma_{LT} = \sqrt{\sigma_{d,L}^2 + (\mu_d \sigma_L)^2}$), deliberately avoiding opaque ML models that fail to beat baselines out-of-sample.
