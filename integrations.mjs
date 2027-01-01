// Decoupled Integrations Architecture (Sources & Destinations)
// Connectors have ZERO direct dependency on node:sqlite; persistence runs strictly through an injected repository adapter.

import { createHash } from 'node:crypto';
import { parseCSV, csv } from './reports.mjs';
import { InputError, decimal, displayQty, key, now, str } from './inventory.mjs';

const escapeXml = value => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;');

const unescapeXml = value => String(value ?? '')
  .replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>')
  .replaceAll('&quot;', '"')
  .replaceAll('&apos;', "'")
  .replaceAll('&amp;', '&');

const safeFormulaCell = value => {
  const s = String(value ?? '');
  return typeof value === 'string' && /^\s*[=+\-@\t\r]/u.test(s) ? "'" + s : s;
};

export const CONNECTOR_TYPES = [
  ['csv', 'CSV con mapeo configurable'],
  ['excel_xml', 'Excel compatible (SpreadsheetML XML)'],
  ['rest_api', 'REST API JSON v1'],
  ['odoo', 'Odoo (product.product / purchase.order / stock.picking)'],
  ['erpnext', 'ERPNext (Item / Purchase Order / Stock Entry)'],
  ['pos_sales', 'Punto de venta / Ventas externas (POS)']
];

// Generate a real multi-sheet Excel Workbook XML (.xls SpreadsheetML 2003, opened natively by Excel & LibreOffice).
export function buildExcelWorkbookXml(sheets) {
  const xmlSheets = sheets.map(({ name, headers, rows }) => {
    const safeName = escapeXml(String(name).slice(0, 31).replace(/[\\/*?:[\]]/g, '_'));
    const headerRow = `<Row>${headers.map(h => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`).join('')}</Row>`;
    const dataRows = rows.map(row => `<Row>${row.map(cell => {
      if (typeof cell === 'number' && Number.isFinite(cell)) {
        return `<Cell><Data ss:Type="Number">${cell}</Data></Cell>`;
      }
      return `<Cell><Data ss:Type="String">${escapeXml(safeFormulaCell(cell ?? ''))}</Data></Cell>`;
    }).join('')}</Row>`).join('\n');
    return `<Worksheet ss:Name="${safeName}"><Table>${headerRow}\n${dataRows}</Table></Worksheet>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="hdr"><Font ss:Bold="1"/></Style>
  </Styles>
  ${xmlSheets}
</Workbook>`;
}

// Parse Excel SpreadsheetML XML (first worksheet) into array of row arrays.
export function parseExcelWorkbookXml(xmlText) {
  const clean = String(xmlText ?? '');
  const sheetMatch = clean.match(/<Worksheet\b[^>]*>[\s\S]*?<Table\b[^>]*>([\s\S]*?)<\/Table>[\s\S]*?<\/Worksheet>/i);
  if (!sheetMatch) throw new InputError('No se encontró una hoja válida en el archivo Excel XML.');
  const rows = [];
  const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
  let rMatch;
  while ((rMatch = rowRegex.exec(sheetMatch[1])) !== null) {
    const cells = [];
    const cellRegex = /<Data\b[^>]*>([\s\S]*?)<\/Data>/gi;
    let cMatch;
    while ((cMatch = cellRegex.exec(rMatch[1])) !== null) {
      cells.push(unescapeXml(cMatch[1]).trim());
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

// Apply user-defined field mapping { targetField: sourceHeaderName } to tabular rows.
export function applyColumnMapping(tabularRows, mapping = {}) {
  if (!tabularRows.length) return [];
  const header = tabularRows[0].map(h => String(h ?? '').trim());
  const indexByHeader = new Map(header.map((h, i) => [h.toLowerCase(), i]));
  const targets = Object.entries(mapping).filter(([, src]) => String(src ?? '').trim() !== '');
  return tabularRows.slice(1).map((record, idx) => {
    const obj = { _rowNumber: idx + 2 };
    if (!targets.length) {
      header.forEach((h, i) => { obj[h.toLowerCase()] = (record[i] ?? '').trim(); });
    } else {
      for (const [target, sourceCol] of targets) {
        const colIdx = indexByHeader.get(String(sourceCol).trim().toLowerCase());
        obj[target] = colIdx !== undefined ? (record[colIdx] ?? '').trim() : '';
      }
    }
    return obj;
  });
}

// --- Decoupled ERP & POS Format Translators ---

export function exportOdooBundle({ products, stock, orders, movements }) {
  return {
    connector: 'odoo',
    schema: 'odoo-18-compatible-payload',
    generated_at: now(),
    'product.product': products.map(p => ({
      default_code: p.sku,
      name: p.name,
      barcode: p.barcode || false,
      standard_price: Number((p.cost / 100).toFixed(2)),
      categ_name: p.category_name,
      uom_name: p.unit_name,
      tracking: p.tracking_mode || 'none'
    })),
    'stock.quant': stock.map(s => ({
      product_default_code: s.sku,
      location_complete_name: s.place,
      quantity: Number(displayQty(s.balance))
    })),
    'purchase.order': orders.map(o => ({
      name: `OC-${o.id}`,
      partner_name: o.supplier_name,
      date_planned: o.due,
      currency_code: o.currency || 'MXN',
      state: o.closed ? 'done' : 'purchase',
      origin: o.note
    })),
    'stock.move': movements.slice(0, 200).map(m => ({
      reference: `OP-${m.operation}`,
      date: m.at,
      product_default_code: m.sku,
      location_name: m.place,
      quantity: Number(displayQty(m.delta)),
      move_type: m.action,
      origin: m.note
    }))
  };
}

export function exportErpNextBundle({ products, stock, orders, movements }) {
  return {
    connector: 'erpnext',
    schema: 'frappe-erpnext-v15-compatible-payload',
    generated_at: now(),
    Item: products.map(p => ({
      doctype: 'Item',
      item_code: p.sku,
      item_name: p.name,
      item_group: p.category_name,
      stock_uom: p.unit_name,
      valuation_rate: Number((p.cost / 100).toFixed(2)),
      has_batch_no: p.tracking_mode === 'lot' ? 1 : 0,
      has_serial_no: p.tracking_mode === 'serial' ? 1 : 0,
      barcodes: p.barcode ? [{ barcode: p.barcode }] : []
    })),
    Bin: stock.map(s => ({
      doctype: 'Bin',
      item_code: s.sku,
      warehouse: s.place,
      actual_qty: Number(displayQty(s.balance))
    })),
    'Purchase Order': orders.map(o => ({
      doctype: 'Purchase Order',
      name: `PO-${o.id}`,
      supplier: o.supplier_name,
      schedule_date: o.due,
      currency: o.currency || 'MXN',
      status: o.closed ? 'Closed' : 'To Receive',
      remarks: o.note
    })),
    'Stock Entry': movements.slice(0, 200).map(m => ({
      doctype: 'Stock Entry',
      name: `STE-${m.operation}`,
      posting_date: m.at.slice(0, 10),
      stock_entry_type: m.action,
      item_code: m.sku,
      warehouse: m.place,
      qty: Number(displayQty(m.delta)),
      remarks: m.note
    }))
  };
}

export function normalizeExternalRecords(connectorType, rawPayload, mapping = {}) {
  const raw = String(rawPayload ?? '').trim();
  if (!raw) throw new InputError('El contenido de entrada está vacío.');

  if (connectorType === 'csv' || connectorType === 'pos_sales') {
    if (raw.startsWith('{') || raw.startsWith('[')) {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed.sales ?? parsed.items ?? parsed.data ?? []);
      return list.map((item, idx) => ({ _rowNumber: idx + 1, ...item }));
    }
    return applyColumnMapping(parseCSV(raw), mapping);
  }
  if (connectorType === 'excel_xml') {
    return applyColumnMapping(parseExcelWorkbookXml(raw), mapping);
  }
  if (connectorType === 'odoo') {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : (parsed['product.product'] ?? parsed.records ?? []);
    return items.map((r, idx) => ({
      _rowNumber: idx + 1,
      sku: r.default_code ?? r.sku ?? '',
      name: r.name ?? '',
      category: r.categ_name ?? r.category ?? '',
      unit: r.uom_name ?? r.unit ?? '',
      supplier: r.supplier ?? '',
      barcode: r.barcode && r.barcode !== false ? String(r.barcode) : '',
      cost: String(r.standard_price ?? r.cost ?? '0'),
      minimum: String(r.minimum ?? '0')
    }));
  }
  if (connectorType === 'erpnext') {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : (parsed.Item ?? parsed.data ?? []);
    return items.map((r, idx) => ({
      _rowNumber: idx + 1,
      sku: r.item_code ?? r.sku ?? '',
      name: r.item_name ?? r.name ?? '',
      category: r.item_group ?? r.category ?? '',
      unit: r.stock_uom ?? r.unit ?? '',
      supplier: r.default_supplier ?? r.supplier ?? '',
      barcode: r.barcodes?.[0]?.barcode ?? r.barcode ?? '',
      cost: String(r.valuation_rate ?? r.cost ?? '0'),
      minimum: String(r.safety_stock ?? r.minimum ?? '0')
    }));
  }
  if (connectorType === 'rest_api') {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : (parsed.data ?? parsed.items ?? []);
    return items.map((r, idx) => ({ _rowNumber: idx + 1, ...r }));
  }
  throw new InputError('Conector no soportado.');
}

// Validate external product catalog payload (dry-run, detects duplicates & missing masters).
export function validateCatalogPayload(adapter, connectorType, rawPayload, mapping = {}) {
  const payloadHash = createHash('sha256').update(String(rawPayload ?? '')).digest('hex');
  const records = normalizeExternalRecords(connectorType, rawPayload, mapping);
  if (!records.length || records.length > 1000) {
    throw new InputError('El lote debe contener entre 1 y 1,000 registros.');
  }
  const catalogs = adapter.getCatalogLookups();
  const seenSkus = new Set(catalogs.existingSkus);
  const seenBarcodes = new Set(catalogs.existingBarcodes);
  const validRows = [];
  const skippedDuplicates = [];
  const errors = [];

  for (const rec of records) {
    const rowNo = rec._rowNumber ?? 0;
    try {
      const sku = str(String(rec.sku ?? '').trim().normalize('NFC').toUpperCase(), 'SKU', 64);
      const name = str(String(rec.name ?? '').trim(), 'Nombre', 120);
      const barcode = str(String(rec.barcode ?? '').trim(), 'Código de barras', 64, true);
      if (seenSkus.has(sku)) {
        skippedDuplicates.push({ row: rowNo, sku, reason: 'SKU ya existente o duplicado en lote' });
        continue;
      }
      if (barcode && seenBarcodes.has(barcode)) {
        skippedDuplicates.push({ row: rowNo, sku, reason: `Código de barras duplicado (${barcode})` });
        continue;
      }
      const cat = catalogs.categories.get(String(rec.category ?? '').trim().normalize('NFC').toLocaleLowerCase('es'));
      const unit = catalogs.units.get(String(rec.unit ?? '').trim().normalize('NFC').toLocaleLowerCase('es'));
      const supName = String(rec.supplier ?? '').trim();
      const sup = supName ? catalogs.suppliers.get(supName.normalize('NFC').toLocaleLowerCase('es')) : null;
      if (!cat) throw new InputError(`Categoría sin registrar (${rec.category || 'vacía'}).`);
      if (!unit) throw new InputError(`Unidad sin registrar (${rec.unit || 'vacía'}).`);
      if (supName && !sup) throw new InputError(`Proveedor sin registrar (${supName}).`);
      decimal(String(rec.cost ?? '0'), 'Costo', 2, true);
      decimal(String(rec.minimum ?? '0'), 'Mínimo', 3, true);
      seenSkus.add(sku);
      if (barcode) seenBarcodes.add(barcode);
      validRows.push({
        sku, name, category: cat.id, unit: unit.id, supplier: sup?.id ?? '',
        barcode, cost: String(rec.cost ?? '0'), minimum: String(rec.minimum ?? '0'),
        categoryName: cat.name, unitName: unit.name, supplierName: sup?.name ?? ''
      });
    } catch (err) {
      errors.push(`Fila ${rowNo}: ${err instanceof InputError ? err.message : err.message}`);
    }
  }
  return { payloadHash, totalRows: records.length, validRows, skippedDuplicates, errors };
}

// Validate POS / external sales payload -> auditable 'out' movements with ticket deduplication.
export function validateSalesPayload(adapter, rawPayload, mapping = {}) {
  const payloadHash = createHash('sha256').update(String(rawPayload ?? '')).digest('hex');
  const records = normalizeExternalRecords('pos_sales', rawPayload, mapping);
  if (!records.length || records.length > 500) {
    throw new InputError('El lote de ventas debe contener entre 1 y 500 renglones.');
  }
  const lookups = adapter.getSalesLookups();
  const seenTickets = new Set(lookups.existingNotes);
  const validRows = [];
  const skippedDuplicates = [];
  const errors = [];

  for (const rec of records) {
    const rowNo = rec._rowNumber ?? 0;
    try {
      const skuKey = String(rec.sku ?? rec.barcode ?? '').trim().normalize('NFC').toUpperCase();
      const product = lookups.productsBySku.get(skuKey) ?? lookups.productsByBarcode.get(String(rec.barcode ?? rec.sku ?? '').trim());
      if (!product) throw new InputError(`Producto no encontrado (${skuKey || 'vacío'}).`);
      const locName = String(rec.location ?? '').trim().toLocaleLowerCase('es');
      const loc = lookups.locationsByName.get(locName) ?? lookups.defaultLocation;
      if (!loc) throw new InputError(`Ubicación no encontrada (${rec.location || 'vacía'}).`);
      const qtyStr = String(rec.quantity ?? rec.qty ?? '').trim();
      decimal(qtyStr, 'Cantidad vendida');
      const ticket = str(String(rec.ticket ?? rec.reference ?? `POS-${rowNo}`).trim(), 'Ticket', 120);
      const note = `POS:${ticket}`;
      if (seenTickets.has(note.toLowerCase())) {
        skippedDuplicates.push({ row: rowNo, ticket, sku: product.sku, reason: 'Ticket ya sincronizado' });
        continue;
      }
      seenTickets.add(note.toLowerCase());
      validRows.push({
        product: product.id, sku: product.sku, location: loc.id, place: loc.place,
        quantity: qtyStr, note, ticket
      });
    } catch (err) {
      errors.push(`Fila ${rowNo}: ${err instanceof InputError ? err.message : err.message}`);
    }
  }
  return { payloadHash, totalRows: records.length, validRows, skippedDuplicates, errors };
}

// Commit validated integration batch through the decoupled adapter and log run status + retry/recovery metadata.
export function executeIntegrationImport(adapter, actor, {
  profileId = null, connectorType, mode = 'catalog', rawPayload, mapping = {}, dryRun = false, idempotencyKey = ''
}) {
  const startedAt = now();
  const safePayload = String(rawPayload ?? '');
  if (Buffer.byteLength(safePayload, 'utf8') > 175000) {
    throw new InputError('La carga útil de integración supera el máximo de 175 KB.');
  }
  const payloadHash = createHash('sha256').update(`${connectorType}|${mode}|${idempotencyKey}|${safePayload}`).digest('hex');

  if (!dryRun && idempotencyKey) {
    const prior = adapter.findCompletedByHash?.(payloadHash);
    if (prior) {
      return {
        runId: prior.id,
        status: 'completed',
        repeated: true,
        totalRows: prior.total_rows,
        importedRows: prior.imported_rows,
        validRows: [],
        skippedDuplicates: [],
        errors: []
      };
    }
  }

  const validation = mode === 'pos_sales'
    ? validateSalesPayload(adapter, safePayload, mapping)
    : validateCatalogPayload(adapter, connectorType, safePayload, mapping);
  const mappingJson = JSON.stringify(mapping ?? {});

  if (dryRun || validation.errors.length > 0) {
    const status = validation.errors.length > 0 ? 'failed' : 'validated';
    const runId = adapter.recordRun({
      profileId, connectorType, direction: 'import', status,
      totalRows: validation.totalRows, importedRows: 0,
      skippedDuplicates: validation.skippedDuplicates.length,
      errorCount: validation.errors.length,
      payloadHash,
      summary: { mode, validCount: validation.validRows.length, idempotencyKey: idempotencyKey || undefined },
      errorLog: validation.errors.join('\n'),
      retryPayload: status === 'failed' ? safePayload : '',
      mappingJson,
      mode,
      startedAt, finishedAt: now(), actorId: actor.id
    });
    return { runId, status, ...validation, importedRows: 0 };
  }

  let importedRows = 0;
  try {
    if (mode === 'pos_sales' && validation.validRows.length > 0) {
      importedRows = adapter.commitSalesRows(actor, validation.validRows);
    } else if (mode === 'catalog' && validation.validRows.length > 0) {
      importedRows = adapter.commitCatalogRows(actor, validation.validRows, safePayload);
    }
    const runId = adapter.recordRun({
      profileId, connectorType, direction: 'import', status: 'completed',
      totalRows: validation.totalRows, importedRows,
      skippedDuplicates: validation.skippedDuplicates.length,
      errorCount: 0,
      payloadHash,
      summary: { mode, importedRows, idempotencyKey: idempotencyKey || undefined },
      errorLog: '',
      retryPayload: '',
      mappingJson,
      mode,
      startedAt, finishedAt: now(), actorId: actor.id
    });
    return { runId, status: 'completed', ...validation, importedRows };
  } catch (err) {
    const runId = adapter.recordRun({
      profileId, connectorType, direction: 'import', status: 'failed',
      totalRows: validation.totalRows, importedRows: 0,
      skippedDuplicates: validation.skippedDuplicates.length,
      errorCount: 1,
      payloadHash,
      summary: { mode, idempotencyKey: idempotencyKey || undefined },
      errorLog: err.message,
      retryPayload: safePayload,
      mappingJson,
      mode,
      startedAt, finishedAt: now(), actorId: actor.id
    });
    throw Object.assign(err, { runId });
  }
}

export function retryIntegrationRun(adapter, actor, runId) {
  const original = adapter.getRunById(runId);
  if (!original) throw new InputError('Ejecución de sincronización no encontrada.', 404);
  if (original.status !== 'failed') throw new InputError('Solo se pueden reintentar sincronizaciones fallidas.', 409);
  if (!original.retry_payload) throw new InputError('Esta ejecución no conserva carga útil para reintento.', 422);
  let mapping = {};
  try { mapping = JSON.parse(original.mapping_json || '{}'); } catch {}
  const result = executeIntegrationImport(adapter, actor, {
    profileId: original.profile_id,
    connectorType: original.connector_type,
    mode: original.mode || 'catalog',
    rawPayload: original.retry_payload,
    mapping,
    dryRun: false
  });
  if (result.status === 'completed') {
    adapter.markRunRecovered(original.id, result.runId);
  }
  return { ...result, retriedRunId: original.id };
}

export function exportOrdersCsv(orders) {
  return csv([
    ['orden', 'proveedor', 'destino', 'creada_utc', 'esperada', 'moneda', 'estado', 'referencia'],
    ...orders.map(o => [`OC-${o.id}`, o.supplier_name, o.place, o.created, o.due, o.currency || 'MXN', o.closed ? 'Cerrada' : 'Abierta', o.note])
  ]);
}

// Thin SQLite repository adapter factory (kept isolated at the boundary so all connectors stay DB-agnostic).
export function createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction }) {
  return {
    getCatalogLookups() {
      const mapTable = tbl => new Map(all(db, `SELECT id,name FROM ${tbl}`).map(r => [r.name.toLocaleLowerCase('es'), r]));
      return {
        categories: mapTable('categories'),
        units: mapTable('units'),
        suppliers: mapTable('suppliers'),
        existingSkus: new Set(all(db, 'SELECT sku FROM products').map(r => r.sku.toUpperCase())),
        existingBarcodes: new Set(all(db, 'SELECT barcode FROM products WHERE barcode IS NOT NULL').map(r => r.barcode))
      };
    },
    getSalesLookups() {
      const products = all(db, 'SELECT id,sku,barcode FROM products');
      const locations = all(db, `SELECT l.id, w.name || ' / ' || l.name AS place, l.name FROM locations l JOIN warehouses w ON w.id=l.warehouse ORDER BY l.id`);
      const existingNotes = new Set(all(db, "SELECT note FROM operations WHERE action='out' AND note LIKE 'POS:%'").map(r => r.note.toLowerCase()));
      const locationsByName = new Map();
      for (const l of locations) {
        locationsByName.set(l.name.toLocaleLowerCase('es'), l);
        locationsByName.set(l.place.toLocaleLowerCase('es'), l);
      }
      return {
        productsBySku: new Map(products.map(p => [p.sku.toUpperCase(), p])),
        productsByBarcode: new Map(products.filter(p => p.barcode).map(p => [p.barcode, p])),
        locationsByName,
        defaultLocation: locations[0] ?? null,
        existingNotes
      };
    },
    commitCatalogRows(actor, rows, rawPayload) {
      mutate(db, actor, 'import', { request: key(), csv: rawPayload, rows, errors: [] });
      return rows.length;
    },
    commitSalesRows(actor, rows) {
      // Single atomic enclosing transaction: either all rows commit or all roll back!
      const exec = () => {
        for (const row of rows) {
          mutate(db, actor, 'move', {
            request: key(), kind: 'out', product: row.product, location: row.location,
            quantity: row.quantity, note: row.note
          });
        }
        return rows.length;
      };
      return transaction ? transaction(db, exec) : exec();
    },
    findCompletedByHash(payloadHash) {
      return one(db, "SELECT * FROM integration_runs WHERE payload_hash=? AND status='completed' ORDER BY id DESC LIMIT 1", payloadHash) ?? null;
    },
    getRunById(runId) {
      return one(db, 'SELECT * FROM integration_runs WHERE id=?', runId) ?? null;
    },
    recordRun(info) {
      return run(db, `INSERT INTO integration_runs(profile_id,connector_type,direction,status,total_rows,imported_rows,skipped_duplicates,error_count,payload_hash,summary_json,error_log,retry_payload,mapping_json,mode,started_at,finished_at,actor)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        info.profileId, info.connectorType, info.direction, info.status,
        info.totalRows, info.importedRows, info.skippedDuplicates, info.errorCount,
        info.payloadHash, JSON.stringify(info.summary ?? {}), info.errorLog ?? '',
        info.retryPayload ?? '', info.mappingJson ?? '{}', info.mode ?? 'catalog',
        info.startedAt, info.finishedAt, info.actorId).lastInsertRowid;
    },
    listProfiles() {
      return all(db, 'SELECT * FROM integration_profiles ORDER BY active DESC, id DESC');
    },
    listRuns(limit = 30) {
      return all(db, `SELECT r.*, p.name AS profile_name, u.name AS actor_name
        FROM integration_runs r
        LEFT JOIN integration_profiles p ON p.id=r.profile_id
        JOIN users u ON u.id=r.actor
        ORDER BY r.id DESC LIMIT ?`, limit);
    },
    markRunRecovered(runId, recoveredByRun = null) {
      run(db, "UPDATE integration_runs SET status='recovered', recovered_by_run=?, finished_at=? WHERE id=? AND status='failed'",
        recoveredByRun, now(), runId);
    }
  };
}
