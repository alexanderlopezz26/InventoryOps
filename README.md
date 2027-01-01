# InventoryOps — Gestión Operativa de Inventarios e Inteligencia de Abastecimiento Local-First

[![InventoryOps CI](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml/badge.svg)](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alexanderlopezz26/InventoryOps)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Platform: Windows x64](https://img.shields.io/badge/Portable-Windows%20x64-0078D6?logo=windows&logoColor=white)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)

**Idioma / Language:** [Español](README.md) · [English](README.en.md)

**InventoryOps** es una aplicación *local-first* de gestión operativa de inventarios, almacén, compras e inteligencia de abastecimiento, construida con **Node.js 24 LTS** y el módulo integrado **`node:sqlite`** (**cero dependencias npm externas**). Está diseñada para pequeños almacenes, negocios y operaciones de distribución que necesitan trazabilidad real, integridad contable en cada movimiento y mejores decisiones de compra sin depender de un ERP complejo ni de una plataforma cloud obligatoria.

---

## Capacidades principales (v2.1)

| Módulo | Descripción |
| --- | --- |
| **Libro inmutable y trazabilidad (v2)** | Entradas, salidas, devoluciones, ajustes y transferencias atómicas (`BEGIN IMMEDIATE`) en SQLite WAL con **lotes**, **números de serie**, **fechas de fabricación y vencimiento**, asignación automática **FEFO / FIFO**, alertas de caducidad y sub-libros inmutables (`lot_ledger`, `serial_events`) ligados a `operations` y `ledger`. Ningún saldo se altera sin movimiento auditable. |
| **Centro de alertas y navegación por dominios** | Barra lateral organizada en 4 dominios (*Operación, Abastecimiento, Inteligencia, Sistema*) y **Centro de Alertas unificado (`/alertas`)** para triaje en 1 clic de desabastos, órdenes vencidas, lotes por vencer/vencidos, conteos cíclicos atrasados y aprobaciones pendientes. |
| **Gestión física de almacén** | Ubicaciones con **zona, pasillo, rack, posición, tipo y capacidad** (`/almacenes`), **políticas configurables de conteo cíclico** (ABC, categoría, ubicación) con detección de vencidos e indicadores de trazabilidad en lote (`/conteos`), y **preparación de pedidos / picking** con escaneo directo (*scan-to-pick*), sugerencia FEFO/FIFO y despacho atómico. |
| **Escaneo HID, GTIN, GS1-128 y SSCC-18** | Soporte nativo para lectores HID de teclado en Movimientos, Conteos, Recepciones (*scan-to-receive*) y Picking (*scan-to-pick*), con parser local de **GTIN-8/12/13/14**, **SSCC-18 (`AI 00`)** con dígito verificador Módulo 10 e identificadores **GS1-128** `(01)`, `(10)`, `(11)`, `(17)`, `(21)`, `(30)` (`/api/v1/parse-barcode`); cámara progresiva opcional vía `BarcodeDetector` (`INVENTORYOPS_ALLOW_CAMERA=1`). *(Parser local básico, sin certificación oficial GS1).* |
| **Abastecimiento, proveedores y devoluciones** | Directorio y scorecard de proveedores (`/proveedores`), catálogo multi-proveedor (`supplier_products`) con **precios, monedas, MOQ, múltiplos de empaque, plazos, variabilidad $\sigma_L$ y calendarios de pedido/entrega**, recepciones parciales con diferencias/rechazos, **devoluciones a proveedor desde la OC** y **comparación de proveedores por producto**. |
| **Planificación avanzada de demanda** | Evaluación cronológica estricta sin fuga temporal (`/pronostico`) con panel explícito de supuestos estadísticos, comparando **Naive**, **Seasonal Naive (7d)**, **MA28**, **Croston-SBA** y **SES ($\alpha=0.2$)** por categoría, comportamiento **ADI / CV²**, SKU y horizonte (7d/14d/28d), incorporando incertidumbre (`P50`/`P80`/`P95`) y variabilidad del plazo ($\sigma_{LT}$). |
| **Compras optimizadas y bandeja de reposición** | Optimizador multi-restricción (`/reposicion`) considerando **presupuesto, MOQ, múltiplos, capacidad de almacenamiento, plazo, riesgo de desabasto, prioridad de SKU, proveedor, costo y nivel de servicio**. Compara 4 políticas y muestra *cuánto, a quién, cuándo, cuánto costará, qué riesgo resuelve y qué restricciones aplican*. **Nunca genera ni envía órdenes automáticamente sin autorización explícita** en la bandeja de aprobación. |
| **Simulador de escenarios de negocio** | Simulador discreto día a día (`/simulacion`) con datos **históricos reales** o **sintéticos deterministas claramente identificados**, midiendo **stockouts, nivel de servicio, inventario promedio, coste de almacenamiento, compras, demanda no atendida, productos inmovilizados, inventario vencido y capital comprometido** frente a políticas baseline. |
| **Integraciones transaccionales y recuperación** | Arquitectura de fuentes y destinos desacoplada del motor SQLite (`/datos` y `POST /api/v1/integrations/import`): mapeo configurable, validación *dry-run*, deduplicación, **importación atómica transaccional**, idempotencia, bitácora (`integration_runs`) y **reintento/recuperación real de corridas fallidas** para **CSV**, **Excel compatible (SpreadsheetML `.xls` multi-hoja)**, **REST API JSON v1**, **Odoo**, **ERPNext** y **ventas POS**. |
| **Seguridad, respaldos y portable Windows x64** | Roles (`Administrador`, `Operador`, `Consulta`), contraseñas `scrypt`, CSRF, CSP estricta, migración automática v1→v2, respaldos verificados con SHA-256 (`backup`, `verify-backup`, `restore`), interfaz bilingüe ES/EN con modo claro/oscuro y paquete portable con Node.js 24.24.0 + WebView2 (`InventoryOps.exe`). |

---

## Arquitectura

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
├── app.mjs              # Servidor HTTP local (127.0.0.1), autenticación scrypt, CSRF, exportaciones y API /api/v1/
├── inventory.mjs        # Reglas de negocio, migración v1→v2, libro inmutable y mutaciones auditables
├── traceability.mjs     # Lotes, series, asignación FEFO/FIFO, alertas de caducidad y cadena de trazabilidad
├── barcode.mjs          # Parser local GTIN-8/12/13/14 y GS1-128 AI para lectores HID (sin certificación GS1)
├── warehouse.mjs        # Posiciones/capacidad, políticas de conteo cíclico y preparación/picking de pedidos
├── procurement.mjs      # Catálogo multi-proveedor, MOQ, múltiplos, calendarios, scorecards y comparativa
├── forecasting.mjs      # Evaluación cronológica (Naive, Seasonal Naive, MA28, Croston-SBA, SES) e incertidumbre σ_LT
├── optimization.mjs     # Optimizador de compras multi-restricción y bandeja de aprobaciones
├── simulator.mjs        # Simulador de políticas de inventario (histórico real y sintético determinista)
├── integrations.mjs     # Conectores desacoplados (CSV, Excel XML, REST, Odoo, ERPNext, POS) y log de runs
├── planning.mjs / portfolio.mjs / reports.mjs / backup.mjs
├── views.mjs / views-ops.mjs / ui.mjs / client.js / i18n.js / style.css
├── launcher/            # Lanzador nativo de bandeja Windows x64 (InventoryOps.exe)
├── scripts/             # Build portable Windows, benchmarks y evaluación UCI Online Retail
├── docs/                # Concurrencia SQLite y escalado, incertidumbre de demanda y estudio UCI
└── test/                # Suite automatizada con node --test (43 pruebas)
```

Consulta las decisiones detalladas en [ARCHITECTURE.md](ARCHITECTURE.md), el análisis de concurrencia SQLite y escalado multiusuario en [docs/SQLITE_CONCURRENCY_AND_SCALING.md](docs/SQLITE_CONCURRENCY_AND_SCALING.md) *(en inglés)*, el atlas navegable offline en [docs/arquitectura.html](docs/arquitectura.html), el estudio de demanda en [docs/DEMAND_UNCERTAINTY.md](docs/DEMAND_UNCERTAINTY.md) y la evaluación empírica UCI en [docs/PRODUCT_RESEARCH_AND_FEATURES.md](docs/PRODUCT_RESEARCH_AND_FEATURES.md) *(en inglés)*.

---

## Uso rápido — Portable para Windows (sin instalación)

1. Descarga **`InventoryOps-Portable-Windows-x64.zip`** y su archivo `.sha256` desde [GitHub Releases](https://github.com/alexanderlopezz26/InventoryOps/releases/latest).
2. Extrae la carpeta completa y ejecuta **`InventoryOps.exe`**.
3. Crea el primer administrador (contraseña ≥ 14 caracteres) y opcionalmente marca **Precargar catálogo operativo de ejemplo** para explorar trazabilidad FEFO/serial, picking, comparación de proveedores, pronóstico y simulación.

---

## Inicio rápido para desarrollo (código fuente)

Requiere únicamente **Node.js 24 LTS** (`>=24.22.3 <25`), sin `npm install` ni compilación:

```powershell
node --version
npm test
npm start
```

Abre `http://127.0.0.1:4310`. Para usar una base separada o puerto distinto:

```powershell
$env:INVENTORY_DB = 'data/practica.sqlite'
$env:INVENTORY_PORT = '4311'
npm start
```

### Respaldo y recuperación verificada

```powershell
node --disable-warning=ExperimentalWarning app.mjs backup data/respaldo-01.sqlite
node --disable-warning=ExperimentalWarning app.mjs verify-backup data/respaldo-01.sqlite
node --disable-warning=ExperimentalWarning app.mjs restore data/respaldo-01.sqlite data/recuperado-01.sqlite
```

---

## API REST local (`/api/v1/`)

Autenticada con cookie de sesión (obtenida vía `POST /login` con cabecera `Origin` exacta).

| Método | Ruta | Propósito |
| --- | --- | --- |
| `GET` | `/api/v1/lookup` | Búsqueda rápida por SKU o código de barras |
| `GET` | `/api/v1/parse-barcode` | Análisis GTIN / GS1-128 / SSCC-18 (lote, vencimiento, fabricación, serie, cantidad) y resolución en catálogo |
| `GET` | `/api/v1/products` | Catálogo de productos, trazabilidad, costos, prioridad y nivel de servicio |
| `GET` | `/api/v1/stock` | Saldos vigentes por producto y ubicación |
| `GET` | `/api/v1/lots` | Saldos vigentes por lote con fechas de fabricación y vencimiento |
| `GET` | `/api/v1/expiring` | Alertas de lotes vencidos y próximos a vencer (`days=30`) |
| `GET` | `/api/v1/movements` | Historial inmutable de movimientos para sincronización incremental |
| `GET` | `/api/v1/orders` | Órdenes de compra paginadas por cursor |
| `GET` | `/api/v1/suppliers` | Scorecards de proveedores (OTIF %, fill rate %, plazo observado y diferencias) |
| `GET` | `/api/v1/replenishment` | Recomendaciones explicables de compra bajo política y restricciones |
| `GET` | `/api/v1/forecast` | Evaluación cronológica comparativa de pronósticos por horizonte |
| `GET` | `/api/v1/simulation` | Resultados comparativos de políticas en el simulador de negocio |
| `GET` | `/api/v1/sku-series` | Serie diaria de salidas por SKU para gráficas interactivas |
| `GET` | `/api/v1/integrations/runs` | Historial de ejecuciones de integración y estado de recuperación |
| `POST` | `/api/v1/integrations/import` | Importación JSON autenticada con `dryRun`, mapeo, deduplicación, transacción atómica e `idempotencyKey` |
| `POST` | `/api/v1/integrations/retry` | Reintento y recuperación atómica de una ejecución fallida por `runId` |

---

## Evaluación empírica de pronósticos (UCI Online Retail)

Evaluación cronológica fuera de muestra (cero fuga de información) sobre **200 SKUs reales** del dataset público **UCI Online Retail** (CC BY 4.0, 1,400 orígenes por horizonte, reproducible con `scripts/eval-forecast-uci.mjs`):

| Horizonte | Naive MAE | Seasonal Naive (7d) MAE | MA28 MAE | Croston-SBA MAE | SES (α=0.2) MAE | Selector parsimonioso MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **7 días** | 171.86 | 98.77 | 88.09 | **85.02** | 93.62 | 88.68 |
| **14 días** | 342.31 | 199.69 | **151.73** | 153.53 | 182.43 | 157.86 |
| **28 días** | 667.36 | 387.76 | **264.83** | 269.03 | 349.01 | 266.92 |

No se introduce ML opaco porque las políticas estadísticas transparentes superan a las alternativas de mayor varianza sobre demanda real errática/irregular sin covariables externas.

---

## Pruebas, CI y decisiones técnicas

- **Suite automatizada (`npm test`)**: **44 pruebas** verificando integridad de libro y sub-libros de lotes/series, asignación FEFO/FIFO, migración v1→v2, concurrencia HTTP (50 retiros FEFO simultáneos, recepciones, transferencias) y contención multi-hilo SQLite WAL, escaneo GTIN/GS1-128/SSCC-18, picking, proveedores, pronósticos, optimización, conectores transaccionales con reintento/recuperación, simulador, seguridad y recuperación de respaldos.
- **CI (`.github/workflows/ci.yml`)**: verifica contrato de Node.js 24, sintaxis de todos los scripts JS/ESM y PowerShell, suite completa con cobertura, diagnóstico SQLite limpio y smoke test del paquete portable Windows x64.
- **Despliegue web / Docker con HTTPS**: detrás de un proxy TLS, configura `INVENTORY_HOST=0.0.0.0`, `INVENTORYOPS_DEPLOYMENT_MODE=web`, `INVENTORYOPS_HTTPS_ONLY=1` e `INVENTORYOPS_ALLOWED_HOSTS=<tu-dominio>` (mantiene `127.0.0.1` y `camera=()` por defecto en el portable; cámara opt-in mediante `INVENTORYOPS_ALLOW_CAMERA=1`).

Consulta [CHANGELOG.md](CHANGELOG.md) *(en inglés)* y [SECURITY.md](SECURITY.md) *(en inglés)*. Licencia [MIT](LICENSE).
