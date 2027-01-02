import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { all, one, run, open, transaction, mutate, credentials, checkPassword, key, digest, now, str, integer, InputError, SCHEMA_VERSION } from './inventory.mjs';
import { analyze, csv, historyRows, historyScope, importHeader, importProducts, locationsQuery, lookupProducts, productsQuery, stockCSV, stockRows } from './reports.mjs';
import { seedDemo } from './demo.mjs';
import { errorPage, login, page, remoteGate } from './views.mjs';
import { makeBackup, restore, verifyBackup } from './backup.mjs';
import { expiringLotsReport, lotStockRows } from './traceability.mjs';
import { resolveScannedBarcode } from './warehouse.mjs';
import { supplierScorecards } from './procurement.mjs';
import { evaluatePortfolioForecasts } from './forecasting.mjs';
import { optimizeProcurement } from './optimization.mjs';
import { buildSimulationDataset, runPolicySimulation } from './simulator.mjs';
import {
  buildExcelWorkbookXml, createSqliteIntegrationAdapter, executeIntegrationImport,
  exportErpNextBundle, exportOdooBundle, exportOrdersCsv, retryIntegrationRun
} from './integrations.mjs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const pages = new Set([
  '/', '/alertas', '/catalogo', '/existencias', '/reposicion', '/movimientos', '/compras',
  '/almacenes', '/proveedores', '/conteos', '/pronostico', '/simulacion',
  '/analisis', '/planificacion', '/datos', '/configuracion', '/admin'
]);
const destination = {
  master: '/catalogo', product: '/catalogo', move: '/movimientos', 'batch-count': '/conteos',
  order: '/compras', receive: '/compras', close: '/compras', import: '/datos',
  user: '/admin', 'user-status': '/admin', 'user-password': '/admin',
  'supplier-product': '/proveedores', 'cycle-policy': '/conteos',
  'pick-create': '/almacenes', 'pick-update': '/almacenes', 'pick-dispatch': '/almacenes', 'pick-cancel': '/almacenes',
  'approval-create': '/reposicion', 'approval-decide': '/reposicion',
  'integration-profile': '/datos', 'integration-run': '/datos', 'integration-retry': '/datos'
};
const formFields = {
  master: 'kind id name warehouse lead lead_std_days currency order_days delivery_days payment_terms contact_note zone aisle rack position location_type capacity',
  product: 'id sku name category unit supplier barcode cost minimum tracking_mode allocation_policy shelf_life_days priority service_level storage_units',
  move: 'kind product location destination quantity note version lot_code lot_id mfg_date expiry_date serial_codes allow_expired',
  'batch-count': 'location note counts',
  order: 'supplier location due note currency lines',
  receive: 'line quantity note order lot_code mfg_date expiry_date serial_codes rejected discrepancy_note',
  close: 'id note',
  import: 'csv confirm',
  user: 'name role password',
  'user-status': 'id active',
  'user-password': 'id password',
  'supplier-product': 'supplier_id product_id supplier_sku unit_price currency moq pack_multiple lead_days lead_std_days preferred active',
  'cycle-policy': 'id name scope_type scope_value frequency_days active',
  'pick-create': 'reference location priority note lines',
  'pick-update': 'id line picked lot_id',
  'pick-dispatch': 'id note',
  'pick-cancel': 'id note',
  'approval-create': 'product supplier location quantity unit_cost currency order_date due_date reason constraints_json policy',
  'approval-decide': 'id decision note',
  'integration-profile': 'id name connector_type direction mapping_json config_json active',
  'integration-run': 'profile_id connector_type mode dry_run mapping_json payload',
  'integration-retry': 'run_id'
};
const makeAsset = (type, file) => {
  const raw = readFileSync(new URL(file, import.meta.url));
  const gz = gzipSync(raw);
  const etag = `"${createHash('sha256').update(raw).digest('hex').slice(0, 16)}"`;
  return { type, raw, gz, etag };
};
const resources = {
  '/style.css': makeAsset('text/css; charset=utf-8', './style.css'),
  '/theme-init.js': makeAsset('text/javascript; charset=utf-8', './theme-init.js'),
  '/client.js': makeAsset('text/javascript; charset=utf-8', './client.js'),
  '/i18n.js': makeAsset('text/javascript; charset=utf-8', './i18n.js'),
  '/favicon.svg': makeAsset('image/svg+xml; charset=utf-8', './favicon.svg')
};
const sessionTime = 12 * 60 * 60 * 1000;
const remoteSessionTime = 4 * 60 * 60 * 1000;
const bodyLimit = 600 * 1024;
const browserHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'DENY'
};

export function checkNode24(version = process.versions.node) {
  const match = String(version ?? '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return { ok: false, version: String(version ?? ''), major: 0, minor: 0, patch: 0 };
  const [, maj, min, pat] = match.map(Number);
  const ok = maj === 24 && (min > 22 || (min === 22 && pat >= 3));
  return { ok, version: `${maj}.${min}.${pat}`, major: maj, minor: min, patch: pat };
}

function send(response, status, value, type = 'text/html; charset=utf-8', headers = {}, request = null) {
  let body = value;
  const outHeaders = { ...browserHeaders, 'Content-Type': type, ...headers };
  if (
    request &&
    !outHeaders['Content-Encoding'] &&
    typeof body === 'string' &&
    Buffer.byteLength(body, 'utf8') >= 2048 &&
    /\bgzip\b/i.test(String(request.headers['accept-encoding'] ?? ''))
  ) {
    body = gzipSync(Buffer.from(body, 'utf8'));
    outHeaders['Content-Encoding'] = 'gzip';
    outHeaders.Vary = outHeaders.Vary ? `${outHeaders.Vary}, Accept-Encoding` : 'Accept-Encoding';
  }
  response.writeHead(status, outHeaders);
  response.end(body);
}

function redirect(response, url, cookieHeader) {
  send(response, 303, '', 'text/plain; charset=utf-8', { Location: url, ...(cookieHeader ? { 'Set-Cookie': cookieHeader } : {}) });
}

function cookie(token, age, secure = false, name = 'inventory_session') {
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
}

function safeEqual(left, right) {
  return typeof left === 'string' && typeof right === 'string' && left.length === right.length && /^[a-f0-9]+$/.test(left)
    && timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function safeEqualText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left.length || left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function validRemoteHost(host) {
  return typeof host === 'string' && host.length >= 4 && host.length <= 253
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(host);
}

function hashRemoteKey(rawKey, saltHex) {
  return createHash('sha256').update(saltHex + ':' + rawKey).digest('hex');
}

function importSignature(token, source, binding) {
  return createHmac('sha256', token).update('inventory-import-v2\n' + binding + '\n' + source).digest('hex');
}

async function readRawBody(request, maxBytes = bodyLimit) {
  if (Number(request.headers['content-length']) > maxBytes) throw new InputError('La solicitud supera el tamaño permitido.', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new InputError('La solicitud supera el tamaño permitido.', 413);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function payload(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new InputError('El formulario no usa un formato compatible.', 415);
  }
  const raw = await readRawBody(request, bodyLimit);
  const fields = new URLSearchParams(raw);
  const result = Object.create(null);
  for (const [name, value] of fields) {
    if (name === 'item' || name === 'qty' || name === 'count_product' || name === 'count_version' || name === 'count_qty') continue;
    if (name === 'lines' || name === 'counts') throw new InputError('Renglones incorrectos.', 400);
    if (Object.hasOwn(result, name)) throw new InputError('El formulario contiene campos repetidos.', 400);
    result[name] = value;
  }
  if (fields.has('item') || fields.has('qty')) {
    const items = fields.getAll('item');
    const quantities = fields.getAll('qty');
    if (items.length !== quantities.length || items.length > 100) throw new InputError('Renglones incorrectos.');
    result.lines = items.map((product, index) => ({ product, quantity: quantities[index] }));
  }
  if (fields.has('count_product') || fields.has('count_version') || fields.has('count_qty')) {
    const products = fields.getAll('count_product');
    const versions = fields.getAll('count_version');
    const quantities = fields.getAll('count_qty');
    if (products.length !== versions.length || products.length !== quantities.length || products.length > 100) {
      throw new InputError('Renglones de conteo incorrectos.');
    }
    result.counts = products.map((product, index) => ({ product, version: versions[index], quantity: quantities[index] }));
  }
  return result;
}

function fetchOrdersJoined(db) {
  return all(db, `SELECT o.*, s.name AS supplier_name, p.place
    FROM orders o JOIN suppliers s ON s.id=o.supplier JOIN (${locationsQuery}) p ON p.id=o.location
    ORDER BY o.id DESC`);
}

function report(db, path, url) {
  if (path === '/export/stock') return ['existencias.csv', stockCSV(db), 'text/csv; charset=utf-8'];
  if (path === '/export/template') return ['productos.csv', csv([importHeader]), 'text/csv; charset=utf-8'];
  if (path === '/export/history') return ['movimientos.csv', csv([
    ['operación', 'fecha_utc', 'tipo', 'sku', 'ubicación', 'delta', 'saldo', 'conteo', 'usuario', 'referencia', 'orden'],
    ...historyRows(db, historyScope(url.searchParams)).map(row => [row.operation, row.at, row.action, row.sku, row.place,
      row.delta / 1000, row.balance / 1000, row.counted == null ? '' : row.counted / 1000, row.actor, row.note, row.order_id])
  ]), 'text/csv; charset=utf-8'];
  if (path === '/export/analysis') return ['analisis.csv', csv([
    ['sku', 'producto', 'unidad', 'abc', 'días', 'demanda', 'saldo', 'pendiente', 'vencido', 'a_tiempo', 'seguridad', 'reorden', 'rotación', 'sugerido', 'riesgo', 'bajo', 'exceso', 'rotación_baja', 'sin_rotación'],
    ...analyze(db, Number(url.searchParams.get('location')) || 0).map(row => [row.sku, row.name, row.unit, row.abc, row.days, row.demand / 1000, row.stock / 1000,
      row.pending / 1000, row.overdue / 1000, row.timely / 1000, row.safety == null ? '' : row.safety / 1000, row.reorder / 1000, row.turnover, row.suggestion / 1000,
      row.risk, row.low, row.excess, row.slow, row.stagnant])
  ]), 'text/csv; charset=utf-8'];
  if (path === '/export/orders') {
    return ['ordenes.csv', exportOrdersCsv(fetchOrdersJoined(db)), 'text/csv; charset=utf-8'];
  }
  if (path === '/export/excel') {
    const stock = stockRows(db);
    const moves = historyRows(db, new URLSearchParams()).slice(0, 500);
    const orders = fetchOrdersJoined(db);
    const xml = buildExcelWorkbookXml([
      { name: 'Existencias', headers: ['SKU', 'Producto', 'Ubicación', 'Unidad', 'Saldo'], rows: stock.map(r => [r.sku, r.name, r.place, r.unit, r.balance / 1000]) },
      { name: 'Movimientos', headers: ['Op', 'Fecha UTC', 'Tipo', 'SKU', 'Ubicación', 'Cambio', 'Saldo', 'Usuario', 'Referencia'], rows: moves.map(r => [r.operation, r.at, r.action, r.sku, r.place, r.delta / 1000, r.balance / 1000, r.actor, r.note]) },
      { name: 'Ordenes', headers: ['Orden', 'Proveedor', 'Destino', 'Esperada', 'Moneda', 'Estado', 'Referencia'], rows: orders.map(o => [`OC-${o.id}`, o.supplier_name, o.place, o.due, o.currency || 'MXN', o.closed ? 'Cerrada' : 'Abierta', o.note]) }
    ]);
    return ['inventoryops-reporte.xls', xml, 'application/vnd.ms-excel; charset=utf-8'];
  }
  if (path === '/export/odoo') {
    const bundle = exportOdooBundle({
      products: all(db, productsQuery + ' ORDER BY sku'),
      stock: stockRows(db),
      orders: fetchOrdersJoined(db),
      movements: historyRows(db, new URLSearchParams()).slice(0, 200)
    });
    return ['inventoryops-odoo.json', JSON.stringify(bundle, null, 2), 'application/json; charset=utf-8'];
  }
  if (path === '/export/erpnext') {
    const bundle = exportErpNextBundle({
      products: all(db, productsQuery + ' ORDER BY sku'),
      stock: stockRows(db),
      orders: fetchOrdersJoined(db),
      movements: historyRows(db, new URLSearchParams()).slice(0, 200)
    });
    return ['inventoryops-erpnext.json', JSON.stringify(bundle, null, 2), 'application/json; charset=utf-8'];
  }
  if (path === '/export/simulation') {
    const dataset = buildSimulationDataset(db, {
      source: url.searchParams.get('source') === 'synthetic' ? 'synthetic' : 'historical',
      location: Number(url.searchParams.get('location')) || 0,
      days: Number(url.searchParams.get('days')) || 45,
      scenarioPreset: url.searchParams.get('preset') || 'normal',
      seed: Number(url.searchParams.get('seed')) || 2026
    });
    const sim = runPolicySimulation(dataset, {
      holdingRateAnnualPct: Number(url.searchParams.get('holding')) || 20,
      serviceLevelTarget: Number(url.searchParams.get('service')) || 0.95
    });
    return ['simulacion-politicas.csv', csv([
      ['fuente', 'politica', 'nivel_servicio_pct', 'dias_stockout', 'eventos_stockout', 'inv_promedio_u', 'inv_promedio_valor', 'coste_almacen', 'ordenes', 'compras_valor', 'demanda_no_atendida_u', 'inmovilizado_u', 'vencido_u', 'capital_comprometido'],
      ...sim.policies.map(p => [
        sim.sourceLabel, p.label, p.fillRatePct, p.stockoutDays, p.stockoutEvents,
        p.avgInventoryUnits / 1000, p.avgInventoryValueCents / 100, p.holdingCostCents / 100,
        p.orderCount, p.purchaseCostCents / 100, p.unmetDemandUnits / 1000,
        p.immobilizedUnits / 1000, p.expiredUnits / 1000, p.committedCapitalCents / 100
      ])
    ]), 'text/csv; charset=utf-8'];
  }
}

function api(db, path, url) {
  if (path === '/api/v1/sku-series') {
    const productId = integer(url.searchParams.get('product'), 'Producto', 1);
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    const row = analyze(db, location).find(item => item.id === productId);
    if (!row) throw new InputError('Producto no encontrado en el análisis.', 404);
    return JSON.stringify({
      quantityScale: 1000,
      product: row.id,
      sku: row.sku,
      name: row.name,
      unit: row.unit,
      stock: row.stock,
      safety: row.safety,
      reorder: row.reorder,
      suggestion: row.suggestion,
      daily: row.daily.slice(-28)
    });
  }
  if (path === '/api/v1/lookup') {
    const q = str(url.searchParams.get('q'), 'Búsqueda', 120);
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    const limit = url.searchParams.has('limit') ? integer(url.searchParams.get('limit'), 'Límite', 1, 25) : 10;
    const found = lookupProducts(db, q, location, limit);
    return JSON.stringify({ quantityScale: 1000, costScale: 100, exact: found.exact, data: found.data });
  }
  if (path === '/api/v1/parse-barcode') {
    const code = str(url.searchParams.get('code') ?? url.searchParams.get('q'), 'Código', 160);
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    const resolved = resolveScannedBarcode(db, code, location, 5);
    return JSON.stringify({ quantityScale: 1000, costScale: 100, ...resolved });
  }
  if (path === '/api/v1/lots') {
    const product = url.searchParams.get('product') ? integer(url.searchParams.get('product'), 'Producto', 0) : 0;
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    return JSON.stringify({ quantityScale: 1000, data: lotStockRows(db, { product, location }) });
  }
  if (path === '/api/v1/expiring') {
    const daysAhead = url.searchParams.get('days') ? integer(url.searchParams.get('days'), 'Días', 1, 365) : 30;
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    return JSON.stringify({ quantityScale: 1000, costScale: 100, data: expiringLotsReport(db, { daysAhead, location }) });
  }
  if (path === '/api/v1/suppliers') {
    return JSON.stringify({ quantityScale: 1000, costScale: 100, data: supplierScorecards(db) });
  }
  if (path === '/api/v1/replenishment') {
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    const policy = url.searchParams.get('policy') || 'risk_first';
    const opt = optimizeProcurement(db, { location, policy });
    return JSON.stringify({
      quantityScale: 1000, costScale: 100,
      policy: opt.policy,
      selectedCount: opt.selectedCount,
      totalCostCents: Number(opt.totalCostCents),
      recommendations: opt.recommendations.map(r => ({ ...r, totalCostCents: Number(r.totalCostCents) }))
    });
  }
  if (path === '/api/v1/forecast') {
    const location = url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0;
    const horizon = url.searchParams.get('horizon') ? integer(url.searchParams.get('horizon'), 'Horizonte', 1, 60) : 7;
    return JSON.stringify({ quantityScale: 1000, ...evaluatePortfolioForecasts(db, { location, horizon }) });
  }
  if (path === '/api/v1/integrations/runs') {
    const adapter = createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction });
    const limit = url.searchParams.has('limit') ? integer(url.searchParams.get('limit'), 'Límite', 1, 100) : 30;
    return JSON.stringify({ data: adapter.listRuns(limit) });
  }
  if (path === '/api/v1/simulation') {
    const dataset = buildSimulationDataset(db, {
      source: url.searchParams.get('source') === 'synthetic' ? 'synthetic' : 'historical',
      location: url.searchParams.get('location') ? integer(url.searchParams.get('location'), 'Ubicación', 0) : 0,
      days: url.searchParams.get('days') ? integer(url.searchParams.get('days'), 'Días', 14, 90) : 45,
      scenarioPreset: url.searchParams.get('preset') || 'normal',
      seed: url.searchParams.get('seed') ? integer(url.searchParams.get('seed'), 'Semilla', 1, 999999) : 2026
    });
    return JSON.stringify({ quantityScale: 1000, costScale: 100, ...runPolicySimulation(dataset) });
  }
  const limit = url.searchParams.has('limit') ? integer(url.searchParams.get('limit'), 'Límite', 1, 200) : 100;
  const after = url.searchParams.has('after') ? integer(url.searchParams.get('after'), 'Cursor', 0, Number.MAX_SAFE_INTEGER) : 0;
  const queries = {
    '/api/v1/products': 'SELECT id,sku,name,category,unit,supplier,barcode,cost,minimum,tracking_mode,allocation_policy,priority,service_level FROM products WHERE id>? ORDER BY id LIMIT ?',
    '/api/v1/stock': `SELECT s.version AS id,s.product,s.location,s.balance,p.sku,u.name AS unit,w.name AS warehouse,l.name AS location_name
      FROM stock s JOIN products p ON p.id=s.product JOIN units u ON u.id=p.unit JOIN locations l ON l.id=s.location
      JOIN warehouses w ON w.id=l.warehouse WHERE s.version>? ORDER BY s.version LIMIT ?`,
    '/api/v1/movements': 'SELECT id,operation,at,action,sku,product,place,location,delta,balance,prior,counted,order_id FROM history WHERE id>? ORDER BY id LIMIT ?',
    '/api/v1/orders': `SELECT o.id,o.supplier,s.name AS supplier_name,o.location,o.created,o.due,o.currency,o.closed,o.note
      FROM orders o JOIN suppliers s ON s.id=o.supplier WHERE o.id>? ORDER BY o.id LIMIT ?`
  };
  if (!Object.hasOwn(queries, path)) throw new InputError('Ruta no encontrada.', 404);
  const results = all(db, queries[path], after, limit + 1);
  const data = results.slice(0, limit);
  return JSON.stringify({ quantityScale: 1000, costScale: 100, next: results.length > limit ? data.at(-1).id : null, data });
}

export function server(db, options = {}) {
  const startedAt = Date.now();
  const controlToken = typeof options.controlToken === 'string' ? options.controlToken : '';
  const onShutdown = typeof options.onShutdown === 'function' ? options.onShutdown : null;
  const dataDir = typeof options.dataDir === 'string' && options.dataDir ? options.dataDir : (process.env.INVENTORYOPS_DATA_DIR || '');
  const httpsOnly = options.httpsOnly ?? (process.env.INVENTORYOPS_HTTPS_ONLY === '1');
  const demoMode = options.demoMode ?? (process.env.INVENTORYOPS_DEMO_MODE === '1');
  const allowCamera = options.allowCamera ?? (process.env.INVENTORYOPS_ALLOW_CAMERA === '1');
  const deploymentMode = (options.deploymentMode ?? process.env.INVENTORYOPS_DEPLOYMENT_MODE ?? 'local').trim().toLowerCase() === 'web' ? 'web' : 'local';
  const rawAllowedHosts = Array.isArray(options.allowedHosts)
    ? options.allowedHosts
    : `${process.env.INVENTORYOPS_ALLOWED_HOSTS ?? ''},${process.env.RENDER_EXTERNAL_HOSTNAME ?? ''}`.split(',');
  const allowedWebHosts = new Set(
    rawAllowedHosts.map(h => String(h ?? '').trim().toLowerCase()).filter(h => validRemoteHost(h))
  );
  const hstsHeaders = httpsOnly ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload' } : {};
  const extraPolicyHeaders = allowCamera ? { 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()' } : {};
  const sendResponse = (response, status, value, type = 'text/html; charset=utf-8', headers = {}, request = null) =>
    send(response, status, value, type, { ...extraPolicyHeaders, ...hstsHeaders, ...headers }, request);
  const redirectResponse = (response, url, cookieHeader) =>
    sendResponse(response, 303, '', 'text/plain; charset=utf-8', { Location: url, ...(cookieHeader ? { 'Set-Cookie': cookieHeader } : {}) });
  const prefsPath = dataDir ? join(dataDir, 'config', 'ui-preferences.json') : '';
  const remote = { enabled: false, host: '', saltHex: '', hashHex: '' };
  const remoteSessions = new Map();
  const attempts = new Map();

  const readUiPrefs = () => {
    const out = { language: null, theme: null };
    if (!prefsPath) return out;
    try {
      const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'));
      if (parsed?.language === 'es' || parsed?.language === 'en') out.language = parsed.language;
      if (parsed?.theme === 'auto' || parsed?.theme === 'light' || parsed?.theme === 'dark') out.theme = parsed.theme;
    } catch {}
    return out;
  };

  const writeUiPrefs = patch => {
    const current = readUiPrefs();
    const next = {
      language: (patch.language === 'es' || patch.language === 'en') ? patch.language : (current.language || 'es'),
      theme: (patch.theme === 'auto' || patch.theme === 'light' || patch.theme === 'dark') ? patch.theme : (current.theme || 'auto')
    };
    if (prefsPath) {
      try {
        mkdirSync(dirname(prefsPath), { recursive: true });
        const tmp = `${prefsPath}.${randomBytes(6).toString('hex')}.tmp`;
        writeFileSync(tmp, JSON.stringify(next), 'utf8');
        renameSync(tmp, prefsPath);
      } catch {}
    }
    return next;
  };

  const attempt = (request, scope = 'login', remoteReq = false) => {
    const clientIp = remoteReq
      ? String(request.headers['cf-connecting-ip'] || request.socket.remoteAddress || 'remote').slice(0, 64)
      : String(request.socket.remoteAddress || 'local').slice(0, 64);
    const bucketKey = `${scope}:${clientIp}`;
    const time = Date.now();
    if (attempts.size >= 1024) {
      for (const [k, v] of attempts) {
        if (time > v.until) attempts.delete(k);
      }
      if (attempts.size >= 1024) attempts.delete(attempts.keys().next().value);
    }
    const last = attempts.get(bucketKey);
    const counter = !last || time > last.until ? { count: 0, until: time + 60000 } : last;
    counter.count++;
    attempts.set(bucketKey, counter);
    if (counter.count > 8) throw new InputError('Demasiados intentos. Espera un minuto.', 429);
    return () => attempts.delete(bucketKey);
  };

  const hasValidRemoteSession = request => {
    const remoteToken = request.headers.cookie?.match(/(?:^|;\s*)inventory_remote=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (!remoteToken) return false;
    const hash = digest(remoteToken);
    const expiry = remoteSessions.get(hash);
    if (!expiry || expiry <= Date.now()) {
      remoteSessions.delete(hash);
      return false;
    }
    return true;
  };

  const healthPayload = () => {
    let dbOk = false;
    let schemaVersion = 0;
    let usersConfigured = false;
    try {
      schemaVersion = one(db, 'PRAGMA user_version').user_version;
      usersConfigured = Boolean(one(db, 'SELECT 1 FROM users LIMIT 1'));
      dbOk = schemaVersion === SCHEMA_VERSION;
    } catch {}
    const nodeInfo = checkNode24();
    return {
      status: dbOk ? 'ok' : 'degraded',
      app: 'InventoryOps',
      version: pkg.version,
      node: process.version,
      nodeCompatible: nodeInfo.ok,
      schemaVersion,
      dbOk,
      usersConfigured,
      remoteEnabled: remote.enabled,
      remoteHost: remote.enabled ? remote.host : null,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000)
    };
  };

  const service = createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, async (request, response) => {
    let path, user, csrf, input, action, isRemote = false;
    try {
      const authority = '127.0.0.1:' + service.address().port;
      const hostHeader = String(request.headers.host ?? '');
      const hostNoPort = hostHeader.split(':', 1)[0].trim().toLowerCase();
      const localHost = hostHeader === authority || (deploymentMode === 'web' && (hostNoPort === '127.0.0.1' || hostNoPort === 'localhost'));
      const webHost = deploymentMode === 'web' && allowedWebHosts.has(hostNoPort);
      const remoteHost = remote.enabled && hostHeader.toLowerCase() === remote.host.toLowerCase() && isLoopback(request.socket.remoteAddress);

      if ((!localHost && !remoteHost && !webHost) || !request.url.startsWith('/') || request.url.startsWith('//')) {
        throw new InputError('Usa la dirección local indicada al iniciar la aplicación.', 400);
      }

      const forwardedHttps = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase() === 'https';
      isRemote = remoteHost;
      if (isRemote && !forwardedHttps) {
        throw new InputError('El acceso remoto requiere HTTPS a través del túnel configurado.', 403);
      }

      if (httpsOnly && !forwardedHttps && request.url !== '/healthz') {
        const targetHost = webHost ? hostNoPort : (isRemote ? remote.host : hostHeader);
        return sendResponse(response, 308, '', 'text/plain; charset=utf-8', { Location: `https://${targetHost}${request.url}` });
      }

      const useHttpsOrigin = isRemote || httpsOnly || (webHost && forwardedHttps);
      const origin = isRemote ? 'https://' + remote.host : (webHost ? `${useHttpsOrigin ? 'https' : 'http'}://${hostHeader}` : 'http://' + authority);
      const url = new URL(request.url, origin);
      if (url.origin !== origin) throw new InputError('La dirección de la solicitud no es válida.', 400);
      path = url.pathname;

      if (request.method !== 'GET' && request.method !== 'POST') throw new InputError('Método no permitido.', 405);

      if (deploymentMode !== 'web' && !isRemote && controlToken && (path === '/__inventoryops_shutdown' || path === '/__inventoryops_remote')) {
        if (request.method !== 'POST') throw new InputError('Método no permitido.', 405);
        if (!isLoopback(request.socket.remoteAddress)) throw new InputError('Acceso denegado.', 403);
        const presented = String(request.headers['x-inventoryops-control-token'] ?? '');
        if (!safeEqualText(presented, controlToken)) throw new InputError('Token de control inválido.', 403);

        if (path === '/__inventoryops_shutdown') {
          send(response, 200, JSON.stringify({ ok: true }), 'application/json; charset=utf-8');
          setImmediate(() => {
            if (onShutdown) onShutdown();
            else service.close();
          });
          return;
        }

        const raw = await readRawBody(request, 8192);
        let cfg;
        try { cfg = JSON.parse(raw); } catch { throw new InputError('JSON de configuración inválido.', 400); }
        remoteSessions.clear();
        if (cfg.enabled) {
          if (!validRemoteHost(cfg.host) || !/^[a-f0-9]{32,128}$/.test(String(cfg.saltHex ?? '')) || !/^[a-f0-9]{64}$/.test(String(cfg.hashHex ?? ''))) {
            throw new InputError('Parámetros de acceso remoto inválidos.', 400);
          }
          remote.enabled = true;
          remote.host = String(cfg.host).toLowerCase();
          remote.saltHex = String(cfg.saltHex);
          remote.hashHex = String(cfg.hashHex);
        } else {
          remote.enabled = false;
          remote.host = '';
          remote.saltHex = '';
          remote.hashHex = '';
        }
        return send(response, 200, JSON.stringify({ ok: true, remoteEnabled: remote.enabled, host: remote.host || null }), 'application/json; charset=utf-8');
      }

      if (request.method === 'GET' && path === '/healthz') {
        if (isRemote || deploymentMode === 'web') {
          return sendResponse(response, 200, JSON.stringify({ status: 'ok' }), 'application/json; charset=utf-8');
        }
        const health = healthPayload();
        return sendResponse(response, health.dbOk ? 200 : 503, JSON.stringify(health), 'application/json; charset=utf-8');
      }

      if (request.method === 'GET' && Object.hasOwn(resources, path)) {
        const asset = resources[path];
        const cacheHeaders = { 'Cache-Control': 'public, max-age=3600', ETag: asset.etag, Vary: 'Accept-Encoding' };
        if (request.headers['if-none-match'] === asset.etag) {
          return send(response, 304, '', asset.type, cacheHeaders);
        }
        const acceptsGzip = /\bgzip\b/i.test(String(request.headers['accept-encoding'] ?? ''));
        if (acceptsGzip) {
          return send(response, 200, asset.gz, asset.type, { ...cacheHeaders, 'Content-Encoding': 'gzip' });
        }
        return send(response, 200, asset.raw, asset.type, cacheHeaders);
      }

      if (path === '/__ui_preferences') {
        if (isRemote && !hasValidRemoteSession(request)) {
          throw new InputError('Se requiere clave de acceso remoto.', 401);
        }
        if (request.method === 'GET') {
          return sendResponse(response, 200, JSON.stringify(readUiPrefs()), 'application/json; charset=utf-8');
        }
        if (request.method === 'POST') {
          if (request.headers.origin !== origin) throw new InputError('Origen del formulario inválido.', 403);
          const raw = await readRawBody(request, 2048);
          let body;
          try { body = JSON.parse(raw); } catch { throw new InputError('JSON de configuración inválido.', 400); }
          const saved = writeUiPrefs(body ?? {});
          return sendResponse(response, 200, JSON.stringify(saved), 'application/json; charset=utf-8');
        }
      }

      if (request.method === 'POST' && request.headers.origin !== origin) {
        throw new InputError('Origen del formulario inválido.', 403);
      }
      const isJsonApiPost = request.method === 'POST' && path.startsWith('/api/v1/');
      if (request.method === 'POST' && !isJsonApiPost) input = await payload(request);

      if (isRemote && !hasValidRemoteSession(request)) {
        if (request.method === 'POST' && path === '/remote-auth') {
          const clearAttempts = attempt(request, 'remote_auth', true);
          const candidate = typeof input.remote_key === 'string' ? input.remote_key.trim() : '';
          const computed = hashRemoteKey(candidate, remote.saltHex);
          if (!candidate || !safeEqual(computed, remote.hashHex)) {
            return sendResponse(response, 401, remoteGate('Clave de acceso remoto incorrecta.', remote.host));
          }
          clearAttempts();
          const nowTs = Date.now();
          for (const [k, exp] of remoteSessions) {
            if (exp <= nowTs) remoteSessions.delete(k);
          }
          if (remoteSessions.size >= 256) remoteSessions.delete(remoteSessions.keys().next().value);
          const newRemoteToken = randomBytes(32).toString('hex');
          remoteSessions.set(digest(newRemoteToken), nowTs + remoteSessionTime);
          return redirectResponse(response, '/', cookie(newRemoteToken, remoteSessionTime / 1000, true, 'inventory_remote'));
        }
        if (path.startsWith('/api/')) throw new InputError('Se requiere clave de acceso remoto.', 401);
        if (request.method === 'GET') return sendResponse(response, 200, remoteGate('', remote.host));
        throw new InputError('Valida primero la clave de acceso remoto.', 403);
      }

      const token = request.headers.cookie?.match(/(?:^|;\s*)inventory_session=([a-f0-9]{48})(?:;|$)/)?.[1];
      if (token) {
        user = one(db, `SELECT u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user
          WHERE s.token=? AND s.expires>? AND u.active=1`, digest(token), Date.now());
        if (user) csrf = createHmac('sha256', token).update('inventory-forms').digest('hex');
      }
      if (request.method === 'GET') {
        if (!user) {
          if (path.startsWith('/api/')) throw new InputError('Se requiere una sesión.', 401);
          return sendResponse(response, 200, login(!one(db, 'SELECT 1 FROM users LIMIT 1'), '', demoMode));
        }
        if (path.startsWith('/api/')) return sendResponse(response, 200, api(db, path, url), 'application/json; charset=utf-8', {}, request);
        if (path === '/admin' && user.role !== 'admin') throw new InputError('Solo un administrador puede abrir esta página.', 403);
        const exported = report(db, path, url);
        if (exported) return sendResponse(response, 200, exported[1], exported[2] || 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${exported[0]}"` }, request);
        if (pages.has(path)) return sendResponse(response, 200, page(db, user, url, csrf, { systemStatus: path === '/configuracion' ? { ...healthPayload(), authority } : null }), 'text/html; charset=utf-8', {}, request);
        throw new InputError('Página no encontrada.', 404);
      }
      if (path === '/demo-login') {
        if (!demoMode) throw new InputError('El acceso de demostración está desactivado.', 403);
        const clearAttempts = attempt(request, 'login', isRemote);
        const id = transaction(db, () => {
          const existing = one(db, "SELECT id, active FROM users WHERE name='demo_operator'");
          if (existing) {
            if (!existing.active) throw new InputError('La cuenta de demostración está desactivada.', 403);
            return existing.id;
          }
          const randomSecret = randomBytes(24).toString('hex');
          const needsSeed = !one(db, 'SELECT 1 FROM products LIMIT 1');
          const initialRole = needsSeed ? 'admin' : 'operator';
          const demoId = run(db, 'INSERT INTO users(name,password,role) VALUES(\'demo_operator\',?,?)', credentials(randomSecret), initialRole).lastInsertRowid;
          if (needsSeed) {
            seedDemo(db, { id: demoId, role: 'admin' });
            run(db, "UPDATE users SET role='operator' WHERE id=?", demoId);
          }
          return demoId;
        });
        clearAttempts();
        const newToken = key();
        transaction(db, () => {
          run(db, 'DELETE FROM sessions WHERE expires<=? OR token=?', Date.now(), token ? digest(token) : '');
          run(db, 'INSERT INTO sessions(token,user,expires) VALUES(?,?,?)', digest(newToken), id, Date.now() + sessionTime);
        });
        return redirectResponse(response, '/', cookie(newToken, sessionTime / 1000, isRemote || httpsOnly));
      }
      if (path === '/setup' || path === '/login') {
        const clearAttempts = attempt(request, 'login', isRemote);
        const name = str(input.name, 'Usuario', 64);
        let id;
        if (path === '/setup') {
          const password = credentials(input.password);
          id = transaction(db, () => {
            if (one(db, 'SELECT 1 FROM users LIMIT 1')) throw new InputError('El espacio ya fue configurado. Inicia sesión.', 409);
            const id = run(db, "INSERT INTO users(name,password,role) VALUES(?,?,'admin')", name, password).lastInsertRowid;
            run(db, "INSERT INTO operations(request,actor,action,at,note,fingerprint) VALUES(?,?,'setup',?,'','')", key(), id, now());
            if (input.demo === '1') seedDemo(db, { id, role: 'admin' });
            return id;
          });
        } else {
          const account = one(db, 'SELECT * FROM users WHERE name=?', name);
          if (!checkPassword(input.password, account?.password) || !account.active) throw new InputError('Usuario o contraseña incorrectos.', 401);
          id = account.id;
        }
        clearAttempts();
        const newToken = key();
        transaction(db, () => {
          run(db, 'DELETE FROM sessions WHERE expires<=? OR token=?', Date.now(), token ? digest(token) : '');
          run(db, 'INSERT INTO sessions(token,user,expires) VALUES(?,?,?)', digest(newToken), id, Date.now() + sessionTime);
        });
        return redirectResponse(response, '/', cookie(newToken, sessionTime / 1000, isRemote || httpsOnly));
      }
      if (isJsonApiPost) {
        if (!user) throw new InputError('Se requiere una sesión.', 401);
        if (user.role === 'reader') throw new InputError('Tu rol no permite ejecutar integraciones.', 403);
        if (path !== '/api/v1/integrations/import' && path !== '/api/v1/integrations/retry') {
          throw new InputError('Ruta no encontrada.', 404);
        }
        const rawJson = await readRawBody(request, 200 * 1024);
        let body;
        try { body = JSON.parse(rawJson); } catch { throw new InputError('JSON de solicitud inválido.', 400); }
        const adapter = createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction });
        if (path === '/api/v1/integrations/retry') {
          const retried = retryIntegrationRun(adapter, user, integer(body?.runId, 'Ejecución'));
          return sendResponse(response, retried.status === 'failed' ? 422 : 200, JSON.stringify(retried), 'application/json; charset=utf-8', {}, request);
        }
        const mode = body?.mode === 'catalog' ? 'catalog' : 'pos_sales';
        if (mode === 'catalog' && user.role !== 'admin') throw new InputError('Solo un administrador puede importar catálogos externos.', 403);
        const result = executeIntegrationImport(adapter, user, {
          profileId: body?.profileId ? Number(body.profileId) : null,
          connectorType: String(body?.connectorType || (mode === 'pos_sales' ? 'pos_sales' : 'rest_api')),
          mode,
          rawPayload: typeof body?.payload === 'string' ? body.payload : JSON.stringify(body?.payload ?? []),
          mapping: body?.mapping && typeof body.mapping === 'object' ? body.mapping : {},
          dryRun: body?.dryRun !== false,
          idempotencyKey: String(body?.idempotencyKey ?? '').slice(0, 64)
        });
        return sendResponse(response, result.status === 'failed' ? 422 : 200, JSON.stringify(result), 'application/json; charset=utf-8', {}, request);
      }
      if (!user || !safeEqual(input.csrf, csrf)) throw new InputError('La sesión del formulario venció. Recarga la página e inicia sesión si es necesario.', 403);
      delete input.csrf;
      if (path === '/logout') {
        run(db, 'DELETE FROM sessions WHERE token=?', digest(token));
        return redirectResponse(response, '/', cookie('', 0, isRemote || httpsOnly));
      }
      action = path.slice(1);
      if (!Object.hasOwn(destination, action)) throw new InputError('Página no encontrada.', 404);
      const permitted = new Set(['request', ...formFields[action].split(' ')]);
      input = Object.fromEntries(Object.entries(input).filter(([field]) => permitted.has(field)));
      let result;
      if (action === 'integration-retry') {
        if (user.role === 'reader') throw new InputError('Tu rol no permite reintentar integraciones.', 403);
        const adapter = createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction });
        const integrationResult = retryIntegrationRun(adapter, user, integer(input.run_id, 'Ejecución'));
        return send(response, 200, page(db, user, new URL('/datos', origin), csrf, {
          integrationResult
        }));
      }
      if (action === 'integration-run') {
        if (user.role === 'reader') throw new InputError('Tu rol no permite ejecutar integraciones.', 403);
        const mode = input.mode === 'catalog' ? 'catalog' : 'pos_sales';
        if (mode === 'catalog' && user.role !== 'admin') throw new InputError('Solo un administrador puede importar catálogos externos.', 403);
        let mapping = {};
        if (input.mapping_json?.trim()) {
          try { mapping = JSON.parse(input.mapping_json); }
          catch { throw new InputError('El mapeo JSON de columnas no es válido.'); }
        }
        const adapter = createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction });
        const integrationResult = executeIntegrationImport(adapter, user, {
          profileId: input.profile_id ? Number(input.profile_id) : null,
          connectorType: input.connector_type || 'csv',
          mode,
          rawPayload: input.payload || '',
          mapping,
          dryRun: input.dry_run !== '0'
        });
        return send(response, 200, page(db, user, new URL('/datos', origin), csrf, {
          integrationResult,
          integrationValues: input
        }));
      }
      if (action === 'import') {
        if (user.role !== 'admin') throw new InputError('Solo un administrador puede importar productos.', 403);
        if (!input.csv || Buffer.byteLength(input.csv) > 175000) throw new InputError('Carga un CSV de hasta 175 KB.');
        if (!input.confirm) {
          const preview = importProducts(db, input.csv);
          const binding = digest(JSON.stringify(preview.rows));
          const confirm = binding + importSignature(token, input.csv, binding);
          return send(response, 200, page(db, user, new URL('/datos', origin), csrf, { preview, confirm, source: input.csv }));
        }
        const binding = input.confirm.slice(0, 64);
        if (!safeEqual(input.confirm, binding + importSignature(token, input.csv, binding))) {
          throw new InputError('El archivo o su confirmación cambió. Vuelve a validarlo.', 409);
        }
        result = transaction(db, () => {
          const preview = importProducts(db, input.csv);
          const current = digest(JSON.stringify(preview.rows));
          return mutate(db, user, action, {
            ...input, rows: preview.rows, errors: binding === current ? preview.errors : ['El catálogo cambió.']
          });
        });
      } else result = mutate(db, user, action, input);
      if (['user-password', 'user-status'].includes(action) && user.id === result.id) return redirectResponse(response, '/', cookie('', 0, isRemote || httpsOnly));
      let target = action === 'move' && input.kind === 'count' ? '/conteos' : destination[action];
      const query = new URLSearchParams({ guardado: '1' });
      if (action === 'order') query.set('orden', result.id);
      if (action === 'close' || action === 'receive') {
        const order = action === 'close' ? result.id : one(db, 'SELECT order_id FROM order_lines WHERE id=?', result.id).order_id;
        query.set('orden', order);
      }
      if (['pick-create', 'pick-update', 'pick-dispatch', 'pick-cancel'].includes(action)) {
        query.set('pedido', result.id);
      }
      if (target === '/conteos') {
        if (action === 'batch-count') {
          query.set('modo', 'lote');
          query.set('location', input.location);
        } else if (action === 'move') {
          query.set('product', input.product);
          query.set('location', input.location);
        }
      }
      return redirect(response, target + '?' + query);
    } catch (error) {
      const constraint = (error.errcode & 255) === 19;
      const busy = (error.errcode & 255) === 5;
      const status = error instanceof InputError ? error.status : constraint ? 409 : busy ? 503 : 500;
      const message = error instanceof InputError ? error.message :
        constraint ? 'El registro coincide con uno existente o no cumple una regla de integridad.' :
        busy ? 'La base de datos está ocupada. Vuelve a intentar.' : 'Ocurrió un error interno. Vuelve a intentar.';
      if (status === 500) console.error('Error interno de aplicación.', error.code ?? error.name);
      if (path?.startsWith('/api/')) return sendResponse(response, status, JSON.stringify({ error: message }), 'application/json; charset=utf-8');
      if (path === '/remote-auth') return sendResponse(response, status, remoteGate(message, remote.host));
      if (path === '/login' || path === '/setup' || path === '/demo-login') return sendResponse(response, status, login(!one(db, 'SELECT 1 FROM users LIMIT 1'), message, demoMode));
      if (user && action && Object.hasOwn(destination, action) && status !== 403 && status !== 500) {
        delete input.password;
        const back = action === 'move' && input.kind === 'count' ? '/conteos' : destination[action];
        const backUrl = new URL(back, 'http://127.0.0.1');
        if (action === 'batch-count') {
          backUrl.searchParams.set('modo', 'lote');
          if (input.location) backUrl.searchParams.set('location', input.location);
        }
        return sendResponse(response, status, page(db, user, backUrl, csrf, {
          error: message, status, action, values: input, order: input.order ?? input.id
        }));
      }
      if (String(request.headers.accept ?? '').includes('text/html')) {
        return sendResponse(response, status, errorPage(status, message));
      }
      return sendResponse(response, status, message, 'text/plain; charset=utf-8');
    }
  });
  return service;
}

function runDiagnostics(dbFile) {
  const nodeInfo = checkNode24();
  const db = open(dbFile);
  try {
    const schemaVersion = one(db, 'PRAGMA user_version').user_version;
    const integrity = one(db, 'PRAGMA integrity_check').integrity_check;
    const users = one(db, 'SELECT COUNT(*) AS count FROM users').count;
    const products = one(db, 'SELECT COUNT(*) AS count FROM products').count;
    const movements = one(db, 'SELECT COUNT(*) AS count FROM ledger').count;
    return {
      ok: integrity === 'ok' && schemaVersion === SCHEMA_VERSION,
      app: 'InventoryOps',
      version: pkg.version,
      node: process.version,
      node24Compatible: nodeInfo.ok,
      database: dbFile,
      schemaVersion,
      integrity,
      counts: { users, products, movements }
    };
  } finally {
    db.close();
  }
}

export function bootstrapWebAdmin(db, env = process.env) {
  if (one(db, 'SELECT 1 FROM users LIMIT 1')) return false;
  const adminUser = String(env.INVENTORYOPS_ADMIN_USER ?? '').trim();
  const adminPassword = String(env.INVENTORYOPS_ADMIN_PASSWORD ?? '');
  if (!adminUser || !adminPassword) return false;
  const passwordHash = credentials(adminPassword);
  const seed = env.INVENTORYOPS_DEMO_MODE === '1';
  transaction(db, () => {
    if (one(db, 'SELECT 1 FROM users LIMIT 1')) return;
    const id = run(db, "INSERT INTO users(name,password,role) VALUES(?,?,'admin')", adminUser, passwordHash).lastInsertRowid;
    run(db, "INSERT INTO operations(request,actor,action,at,note,fingerprint) VALUES(?,?,'setup',?,'','')", key(), id, now());
    if (seed) seedDemo(db, { id, role: 'admin' });
  });
  return true;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const usage = 'Uso: node app.mjs [diagnostics | backup <archivo> | verify-backup <respaldo> | restore <respaldo> <archivo-nuevo>]';
  const dbFile = resolve(process.env.INVENTORY_DB || 'data/inventory.sqlite');
  if (command === 'diagnostics' && args.length === 0) {
    console.log(JSON.stringify(runDiagnostics(dbFile), null, 2));
  } else if (command === 'backup' && args.length === 1) {
    await makeBackup(dbFile, args[0]);
    console.log('Respaldo y huella creados.');
  } else if (command === 'verify-backup' && args.length === 1) {
    await verifyBackup(args[0]);
    console.log('Respaldo verificado. La huella y las comprobaciones de inventario coinciden.');
  } else if (command === 'restore' && args.length === 2) {
    await restore(args[0], args[1]);
    console.log('Recuperación verificada en el nuevo archivo.');
  } else if (command === undefined) {
    const nodeInfo = checkNode24();
    if (!nodeInfo.ok) {
      console.warn(`Aviso: InventoryOps está validado para Node.js >=24.22.3 <25 (actual: ${process.version}).`);
    }
    const port = integer(process.env.PORT || process.env.INVENTORY_PORT || '4310', 'Puerto', 1, 65535);
    const listenHost = (process.env.INVENTORY_HOST || '127.0.0.1').trim() || '127.0.0.1';
    const controlToken = process.env.INVENTORY_CONTROL_TOKEN || '';
    const db = open(dbFile);
    bootstrapWebAdmin(db, process.env);
    let closed = false;
    const shutdown = () => {
      if (closed) return;
      closed = true;
      service.close(() => {
        try { db.close(); } catch {}
        process.exit(0);
      });
      setTimeout(() => {
        try { db.close(); } catch {}
        process.exit(0);
      }, 3000).unref();
    };
    const service = server(db, { controlToken, onShutdown: shutdown, dataDir: process.env.INVENTORYOPS_DATA_DIR || dirname(dbFile) });
    service.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? 'El puerto está ocupado. Configura INVENTORY_PORT.' : 'No se pudo iniciar el servidor local.');
      db.close();
      process.exitCode = 1;
    });
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    service.listen(port, listenHost, () => console.log(`InventoryOps → http://${listenHost}:${port}`));
  } else if (command === '--help' && args.length === 0) console.log(usage);
  else throw new InputError(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof InputError ? error.message : `La operación no pudo completarse (${error.code ?? error.message}).`);
    process.exitCode = 1;
  });
}
