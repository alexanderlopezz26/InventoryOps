# Investigación de Mercado, Datasets y Funcionalidades — InventoryOps

Este documento centraliza la investigación competitiva, el manifiesto de datasets públicos autorizados, la evaluación empírica de pronósticos y la documentación técnica de las mejoras implementadas en InventoryOps.

---

## 1. Investigación de Mercado y Competencia

Fuentes consultadas (2025–2026): sitios oficiales y documentación (`sortly.com`, `inventree.org`, `odoo.com`), reseñas de usuarios en G2, Capterra y Reddit (`r/InventoryManagement`). Se distinguen explícitamente hechos de documentación oficial frente a opiniones recurrentes de usuarios.

| Solución | Segmento y precio (fuente pública) | Fortalezas clave | Limitaciones / quejas frecuentes (reseñas) | Oportunidad para InventoryOps |
|---|---|---|---|---|
| **inFlow Inventory** | PyMEs / D2C; planes desde ~USD $99/mes (Capterra) | Escaneo de códigos de barras, etiquetas, integraciones eCommerce | Saltos de precio por volumen/equipo; hojas de conteo rígidas (difícil filtrar ceros por ubicación); paridad limitada en app móvil | Hojas de conteo cíclico por ubicación con filtro de ceros y $0 de suscripción |
| **Sortly** | Equipos pequeños / activos; plan inicial ~USD $49/mes (Capterra / sitio oficial) | Interfaz visual simple, rápida adopción | Alzas agresivas de precio en renovaciones (Reddit); límites estrictos por número de ítems únicos; lentitud con catálogos grandes | Sin límites artificiales de SKUs, paginación ligera (<35 KB HTML) y operación 100% local |
| **Zoho Inventory** | PyMEs en ecosistema Zoho; plan gratuito y de pago (Capterra) | Integración con Zoho Books/CRM | Reportes nativos y pronósticos insuficientes (usuarios reportan necesidad de pagar Zoho Analytics y escribir SQL); curva de aprendizaje alta | Análisis ABC, rotación, reorden, simulación y comparación presupuestal nativos y auditables |
| **InvenTree** | Open-source (Python/Django), manufactura/electrónica (doc. oficial) | BOMs, trazabilidad serial, escaneo 1D/2D y ECIA | Requiere servidor/BD dedicada y mayor mantenimiento; menos orientado a reposición estadística general de PyMEs | Cero dependencias externas, ejecutable portable con SQLite integrado y libro inmutable |
| **Odoo Inventory** | Open-source / Enterprise ERP (doc. oficial) | Conteo cíclico por ubicación ("Count Entire Locations"), app de código de barras, reglas min-max | Complejidad de ERP completo; funciones avanzadas de código de barras y multialmacén ligadas a suscripción Enterprise | Flujo enfocado en operación real: escaneo rápido por teclado/HID, conteo por ubicación y OC consolidada por proveedor |

---

## 2. Manifiesto de Datasets Públicos y Evaluación de Pronósticos

### Dataset registrado

| Campo | Valor |
|---|---|
| **Nombre** | UCI Online Retail (ID 352) |
| **Fuente / DOI** | UCI Machine Learning Repository — `https://doi.org/10.24432/C5BW33` |
| **URL de descarga** | `https://archive.ics.uci.edu/static/public/352/online+retail.zip` |
| **Licencia** | **CC BY 4.0** (uso comercial y derivación permitidos con atribución) |
| **Atribución** | Daqing Chen (2015), *Online Retail Dataset*, UCI Machine Learning Repository |
| **SHA-256 (ZIP)** | `f5385cbb54bbebf7196389109c6b0621faab0c304e3702548165e71c84aede8b` |
| **Tamaño / volumen** | 23.7 MB ZIP · 541,909 transacciones · 528,929 ventas válidas · 10,624 cancelaciones/devoluciones · 3,818 SKUs únicos · 275,180 registros diarios (2010-12-01 a 2011-12-09) |
| **Almacenamiento** | Excluido de Git (`.cache/datasets/uci-online-retail/`). Reproducible mediante `python scripts/fetch-uci-retail.py` |

### Evaluación empírica fuera de muestra (`scripts/eval-forecast-uci.mjs`)

Evaluación estrictamente cronológica (sin fuga de datos) sobre **200 SKUs reales** (100 de demanda continua y 100 de demanda intermitente), **1,400 orígenes de evaluación** por horizonte (7 y 14 días):

| Horizonte | Método | MAE (unidades) | RMSE (unidades) | Sesgo (unidades) |
|---|---|---:|---:|---:|
| **7 días** | Media móvil 28 días (`ma28`) | 88.09 | 179.36 | -17.37 |
| **7 días** | **InventoryOps actual (`MA28` vs `Croston-SBA`)** | **87.38** | **178.91** | -17.62 |
| **7 días** | Suavizamiento exponencial `SES(0.2)` | 93.62 | 194.46 | -29.71 |
| **7 días** | Suavizamiento exponencial `SES(0.1)` | 86.89 | 179.79 | -22.38 |
| **7 días** | Selector 3-vías (`MA28 + SBA + SES`) | 90.64 | 183.80 | -16.28 |
| **14 días** | Media móvil 28 días (`ma28`) | 151.73 | 297.94 | -15.20 |
| **14 días** | **InventoryOps actual (`MA28` vs `Croston-SBA`)** | **150.86** | **297.22** | -14.78 |
| **14 días** | Suavizamiento exponencial `SES(0.2)` | 182.43 | 392.37 | -9.18 |
| **14 días** | Suavizamiento exponencial `SES(0.1)` | 161.19 | 320.39 | -7.64 |
| **14 días** | Selector 3-vías (`MA28 + SBA + SES`) | 160.13 | 314.12 | -6.14 |

**Decisión basada en evidencia:** El selector actual (`MA28` vs `Croston-SBA`) supera a `SES(0.1)`, `SES(0.2)` y a la selección de 3 vías en RMSE a 7 días y en MAE/RMSE a 14 días (especialmente en SKUs intermitentes: MAE 74.95 vs 76.52 de MA28 y 82.21 de SES). Por ello se mantiene el algoritmo actual sin añadir complejidad innecesaria.

---

## 3. Funcionalidades Implementadas y Métricas Verificadas

### 3.1 Escaneo rápido de código de barras / SKU (`GET /api/v1/lookup` + barra HID)
- **Problema:** Los operadores en `/movimientos` y `/conteos` debían buscar manualmente en listas `<select>` extensas pese a contar con códigos de barras.
- **Arquitectura:** Endpoint autenticado `GET /api/v1/lookup?q=...&location=...` (`app.mjs`, `reports.mjs`) que busca primero coincidencia exacta en los índices `UNIQUE` de `products.barcode` y `products.sku` y recurre a `LIKE ... ESCAPE '\'` para búsqueda parcial. Consulta el saldo actual mediante búsqueda B-tree directa en `ledger_pair(product, location, id DESC)`. En el cliente (`client.js`), la barra `[data-scan-bar]` soporta lectores USB/Bluetooth HID (teclado + Enter), selecciona el producto, muestra saldo actual y enfoca la cantidad.
- **Métricas (2,000 SKUs / 50,000 asientos):** búsqueda exacta **0.297 ms** (optimizada desde 10.58 ms; 35x más rápida); búsqueda parcial **0.805 ms** (desde 88.49 ms; 110x más rápida).
- **Límites:** No requiere cámara ni permisos de navegador; orientado a lectores HID o captura por teclado.

### 3.2 Conteo cíclico por ubicación (`POST /batch-count` en `/conteos?modo=lote`)
- **Problema:** Conciliar inventario físico un SKU a la vez requería múltiples recargas por artículo.
- **Arquitectura:** Nueva acción `batch-count` en `inventory.mjs` (roles `admin` y `operator`), que valida entre 1 y 100 conteos en una sola transacción `BEGIN IMMEDIATE`. Verifica la `version` optimista de cada SKU; si cualquier saldo cambió concurrentemente, revierte todo el lote con HTTP `409` indicando el SKU afectado. Registra una única operación `action='count'` con múltiples asientos inmutables en `ledger`, 100% compatible con esquema v1 y `validate(db)`. Incluye filtro para ocultar saldos en cero y omite filas vacías.

### 3.3 Reabastecimiento consolidado por proveedor (`/analisis` → `/compras?nueva=1&reponer=1`)
- **Problema:** `/analisis` solo permitía preparar una orden de compra por un único SKU.
- **Arquitectura:** `supplierReplenishmentGroups()` en `reports.mjs` agrupa los SKU con compra sugerida por proveedor preferido, calculando conteo de SKUs, SKUs en riesgo y costo estimado exacto en centavos (`BigInt`). Al pulsar **Preparar orden consolidada**, `/compras` prellena automáticamente hasta 100 renglones sugeridos para revisión y confirmación manual.

### 3.4 Escalabilidad y paginación (`/catalogo`, `/existencias`, `/analisis`)
- **Problema:** Con 2,000 SKUs, el HTML sin paginar alcanzaba 450–917 KB por página.
- **Arquitectura:** Helper `paginate()` (50 filas por página) + filtros por búsqueda (`q`, incluyendo código de barras en `/existencias`) y por señal operativa (`signal`) en `/analisis`. Las exportaciones CSV siguen entregando el conjunto completo.
- **Métricas antes vs después (2,000 SKUs / 50,000 asientos):**
  - `/catalogo`: **450 KB → 24 KB** (-94.7%)
  - `/existencias`: **614 KB → 24 KB** (-96.1%)
  - `/analisis`: **917 KB → 32 KB** (-96.5%)

### 3.5 Verificación de concurrencia y exactitud (`test/real-world-ops.test.mjs`)
- **Pruebas automatizadas verificadas:**
  - 20 retiros HTTP simultáneos sobre saldo exacto de 10 → 10 exitosos, 10 HTTP 409, saldo final `0` (nunca negativo).
  - 10 envíos HTTP concurrentes con la misma clave de idempotencia `request` → 1 solo asiento registrado.
  - 10 recepciones HTTP concurrentes de 3 unidades sobre una línea de OC de 10 → máximo 3 exitosas (`9 <= 10`).
  - 12 transferencias bidireccionales simultáneas (`A→B` y `B→A`) → conservación exacta del saldo total.
  - Contención multi-hilo sobre archivo SQLite en modo WAL (`worker_threads`) → 0 actualizaciones perdidas, 0 corrupción, `validate(db)` aprobado.
