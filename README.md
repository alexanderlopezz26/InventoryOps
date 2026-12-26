# InventoryOps — Gestión de Inventario, Conciliación y Planificación Local

[![InventoryOps CI](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml/badge.svg)](https://github.com/alexanderlopezz26/InventoryOps/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alexanderlopezz26/InventoryOps)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24 LTS](https://img.shields.io/badge/Node.js-24%20LTS-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Platform: Windows x64](https://img.shields.io/badge/Portable-Windows%20x64-0078D6?logo=windows&logoColor=white)](https://github.com/alexanderlopezz26/InventoryOps/releases/latest)

**Idioma / Language:** [Español](README.md) · [English](README.en.md)

**InventoryOps** es una aplicación *local-first* sin dependencias npm externas, construida con **Node.js 24 LTS** y el módulo integrado **`node:sqlite`**, para gestionar existencias mediante un libro inmutable, conciliar almacenes, simular escenarios de abastecimiento y optimizar compras conjuntas bajo presupuesto. Incluye **interfaz bilingüe completa (Español / English)**, respaldos verificados con SHA-256 y distribución portable autocontenida para Windows x64.

---

## Capacidades principales

| Módulo | Descripción |
| --- | --- |
| **Libro inmutable de inventario** | Entradas, salidas, ajustes, devoluciones y transferencias atómicas (`BEGIN IMMEDIATE`) en SQLite WAL con 3 decimales en cantidades y 2 en costo de referencia. |
| **Compras y recepciones parciales** | Órdenes de compra multi-renglón con recepciones parciales por referencia única de entrega y cierre documentado de saldos pendientes. |
| **Conteos cíclicos con control de versión** | Conciliación física por almacén y ubicación que detecta movimientos concurrentes y registra diferencias con auditoría. |
| **Análisis y planificación por escenarios** | Clasificación ABC, rotación, stock de seguridad, punto de reorden, selector `MA28` vs `Croston-SBA`, simulación de demanda (0–300 %) y demoras, y comparación exacta de compras conjuntas bajo presupuesto (2–12 SKUs). |
| **Importación CSV y escaneo rápido** | Validación previa con vista previa idempotente (hasta 1,000 productos / 175 KB), búsqueda rápida por código de barras/SKU (`GET /api/v1/lookup`) y exportación CSV segura contra inyección de fórmulas. |
| **Seguridad, roles y respaldos** | Roles (`Administrador`, `Operador`, `Consulta`), contraseñas con `scrypt`, tokens CSRF, CSP estricta y comandos `backup`, `verify-backup` y `restore` verificados con SHA-256. |
| **Portable Windows x64 (ES / EN)** | Paquete `InventoryOps-Portable-Windows-x64.zip` con Node.js 24.24.0 embebido y lanzador nativo de bandeja (`InventoryOps.exe` + WebView2). Sin instalador ni dependencias externas. |

---

## Arquitectura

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
├── app.mjs            # Servidor HTTP local (127.0.0.1), autenticación scrypt, CSRF y API /api/v1/
├── inventory.mjs      # Reglas de negocio, libro inmutable, transferencias, recepciones y conteos
├── planning.mjs       # Simulador de escenarios, pronósticos MA28 / Croston-SBA y demoras
├── portfolio.mjs      # Comparación de compras conjuntas y optimización exacta bajo presupuesto
├── reports.mjs        # Análisis ABC, rotación, stock de seguridad, importación/exportación CSV
├── backup.mjs         # Respaldo en línea, verificación SHA-256 y restauración segura
├── views.mjs / ui.mjs # Renderizado HTML semántico y componentes de interfaz
├── client.js / i18n.js# Mejoras progresivas de cliente y catálogo bilingüe ES / EN
├── launcher/          # Lanzador nativo de bandeja Windows x64 (InventoryOps.exe)
├── scripts/           # Build portable Windows, benchmarks y evaluación UCI Online Retail
├── docs/              # Estudio de incertidumbre de demanda, evaluación UCI y atlas de arquitectura
└── test/              # Suite automatizada con node --test
```

Consulta las decisiones detalladas en [ARCHITECTURE.md](ARCHITECTURE.md), el atlas navegable offline en [docs/arquitectura.html](docs/arquitectura.html), el estudio de demanda en [docs/DEMAND_UNCERTAINTY.md](docs/DEMAND_UNCERTAINTY.md) y la evaluación empírica UCI en [docs/PRODUCT_RESEARCH_AND_FEATURES.md](docs/PRODUCT_RESEARCH_AND_FEATURES.md) *(en inglés)*.

---

## Uso rápido — Portable para Windows (sin instalación)

1. Descarga **`InventoryOps-Portable-Windows-x64.zip`** y su archivo `.sha256` desde [GitHub Releases](https://github.com/alexanderlopezz26/InventoryOps/releases/latest).
2. Extrae la carpeta completa y ejecuta **`InventoryOps.exe`**.
3. Crea el primer administrador (contraseña ≥ 14 caracteres) y opcionalmente marca **Cargar datos sintéticos** para explorar escenarios de planificación y compras.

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

Autenticada con cookie de sesión (obtenida vía `POST /login` con cabecera `Origin` exacta). Las respuestas de catálogo/movimientos devuelven `{ quantityScale, costScale, next, data }` (cantidades ÷ 1,000; costos ÷ 100) con paginación por cursor (`limit` 1–200, `after`).

| Método | Ruta | Propósito |
| --- | --- | --- |
| `GET` | `/api/v1/lookup` | Búsqueda rápida por SKU o código de barras (compatible con lector HID) |
| `GET` | `/api/v1/products` | Catálogo de productos, atributos, costos y mínimos |
| `GET` | `/api/v1/stock` | Saldos vigentes por producto y ubicación |
| `GET` | `/api/v1/movements` | Historial inmutable de movimientos para sincronización incremental |

---

## Evaluación empírica de pronósticos (UCI Online Retail)

Evaluación cronológica fuera de muestra sobre **200 SKUs reales** del dataset público **UCI Online Retail** (CC BY 4.0, 1,400 orígenes por horizonte, reproducible con `scripts/eval-forecast-uci.mjs`):

| Horizonte | Método | MAE (unidades) | RMSE (unidades) |
| --- | --- | ---: | ---: |
| **7 días** | Media móvil 28 días (`ma28`) | 88.09 | 179.36 |
| **7 días** | **InventoryOps (`MA28` vs `Croston-SBA`)** | **87.38** | **178.91** |
| **14 días** | Media móvil 28 días (`ma28`) | 151.73 | 297.94 |
| **14 días** | **InventoryOps (`MA28` vs `Croston-SBA`)** | **150.86** | **297.22** |

---

## Pruebas, CI y decisiones técnicas

- **CI (`.github/workflows/ci.yml`)**: verifica contrato de Node.js 24, sintaxis de todos los scripts JS/ESM y PowerShell, suite completa `npm test`, diagnóstico SQLite limpio y smoke test del paquete portable Windows x64 (incluyendo prueba de estrés de 40 ciclos del menú de bandeja y `--self-test`).
- **Decisiones clave**:
  - Un **libro inmutable** conserva la trazabilidad completa de cada movimiento y evita saldos inconsistentes.
  - Separar **planificación, propuesta y recepción** permite simular escenarios y presupuesto antes de alterar existencias.
  - **Cero dependencias npm**: todo corre sobre la librería estándar de Node.js 24 y SQLite integrado, reduciendo superficie de ataque y simplificando la distribución portable.
- **Despliegue web / Docker con HTTPS**: detrás de un proxy TLS (Render, Koyeb, AWS ALB o Nginx), configura `INVENTORY_HOST=0.0.0.0`, `INVENTORYOPS_DEPLOYMENT_MODE=web`, `INVENTORYOPS_HTTPS_ONLY=1` e `INVENTORYOPS_ALLOWED_HOSTS=<tu-dominio>` (soporta `PORT`, compresión `gzip` dinámica, auto-bootstrap vía `INVENTORYOPS_ADMIN_USER`/`PASSWORD` + `INVENTORYOPS_DEMO_MODE=1` y `.github/workflows/deploy-web.yml`; mantiene `127.0.0.1` y `0` por defecto en el portable).

Consulta [CHANGELOG.md](CHANGELOG.md) *(en inglés)* y [SECURITY.md](SECURITY.md) *(en inglés)*. Licencia [MIT](LICENSE).
