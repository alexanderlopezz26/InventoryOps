import { all, day, offset, decimal, displayQty, InputError } from './inventory.mjs';

export const productsQuery = `SELECT p.*,c.name AS category_name,u.name AS unit_name,
  s.name AS supplier_name,COALESCE(s.lead,7) AS lead
  FROM products p JOIN categories c ON c.id=p.category JOIN units u ON u.id=p.unit
  LEFT JOIN suppliers s ON s.id=p.supplier`;

export const locationsQuery = `SELECT l.*,w.name || ' / ' || l.name AS place
  FROM locations l JOIN warehouses w ON w.id=l.warehouse`;

export function historyScope(query) {
  const scope = new URLSearchParams();
  for (const name of ['product','location','kind','from','to']) {
    const value = query.get(name);
    if (value) scope.set(name,value);
  }
  return scope;
}

export function historyRows(db, scope, page) {
  const conditions = [];
  const values = [];
  const columns = {
    product:'product=?', location:'location=?', kind:'action=?', from:'at>=?', to:'at<=?'
  };
  for (const [name,value] of scope) {
    conditions.push(columns[name]);
    values.push(name === 'to' ? value+'T23:59:59.999Z' : value);
  }
  if (page?.before) {
    conditions.push('id<?');
    values.push(page.before);
  }
  const where = conditions.length ? ' WHERE '+conditions.join(' AND ') : '';
  return all(db, 'SELECT * FROM history'+where+' ORDER BY id DESC'+(page ? ' LIMIT 51' : ''), ...values);
}

const analyzeCache = new WeakMap();

function dbFingerprint(db) {
  const row = db.prepare(`SELECT
    COALESCE((SELECT MAX(id) FROM operations),0) AS op_id,
    COALESCE((SELECT COUNT(*) FROM products),0) AS prod_n,
    COALESCE((SELECT SUM(received)+SUM(closed*1000000)+COUNT(*) FROM order_lines l JOIN orders o ON o.id=l.order_id),0) AS ord_sig`).get();
  return `${row.op_id}:${row.prod_n}:${row.ord_sig}`;
}

export function analyze(db, location = 0, date = new Date(), productId = null) {
  // Only complete UTC days enter the demand estimate. Live stock and orders include today.
  const end = day(date);
  const isBatch = Array.isArray(productId);
  const cacheKey = `${location}|${end}|${isBatch ? productId.join(',') : (productId ?? 'all')}`;
  const fp = dbFingerprint(db);
  let dbMap = analyzeCache.get(db);
  if (!dbMap) {
    dbMap = new Map();
    analyzeCache.set(db, dbMap);
  }
  const hit = dbMap.get(cacheKey);
  if (hit && hit.fp === fp) return hit.result;

  const start = day(offset(date, -90));
  const dates = Array.from({ length: 90 }, (_, i) => day(offset(start, i)));
  const group = rows => {
    const result = Map.groupBy(rows, row => row.product);
    return product => result.get(product) ?? [];
  };
  let ledgerProduct = '';
  let stockProduct = '';
  let prodWhere = '';
  let productArgs = [];
  if (isBatch) {
    const ph = productId.map(() => '?').join(',');
    ledgerProduct = ` AND l.product IN (${ph})`;
    stockProduct = ` AND product IN (${ph})`;
    prodWhere = ` WHERE p.id IN (${ph})`;
    productArgs = productId;
  } else if (productId !== null) {
    ledgerProduct = ' AND l.product=?';
    stockProduct = ' AND product=?';
    prodWhere = ' WHERE p.id=?';
    productArgs = [productId];
  }
  const changes = group(all(db, `SELECT l.product,substr(o.at,1,10) AS date,
    SUM(l.delta) AS delta,SUM(CASE WHEN o.action='out' THEN -l.delta ELSE 0 END) AS demand
    FROM operations o JOIN ledger l ON l.operation=o.id WHERE o.at>=? AND o.at<? AND (?=0 OR l.location=?)${ledgerProduct}
    GROUP BY l.product,date ORDER BY date`, start, end, location, location, ...productArgs));
  const openings = group(all(db, `SELECT l.product,SUM(l.delta) AS total FROM operations o JOIN ledger l ON l.operation=o.id
    WHERE o.at<? AND (?=0 OR l.location=?)${ledgerProduct} GROUP BY l.product`, start, location, location, ...productArgs));
  const stocks = group(all(db, 'SELECT product,SUM(balance) AS total FROM stock WHERE (?=0 OR location=?)'+stockProduct+' GROUP BY product',
    location, location, ...productArgs));
  const incoming = group(all(db, `SELECT l.product,o.due,SUM(l.quantity-l.received) AS quantity
    FROM orders o JOIN order_lines l ON l.order_id=o.id WHERE o.closed=0 AND l.received<l.quantity AND (?=0 OR o.location=?)${ledgerProduct}
    GROUP BY l.product,o.due`, location, location, ...productArgs));

  const products = all(db, productsQuery + prodWhere, ...productArgs);
  const results = products.map(product => {
    const activity = new Map(changes(product.id).map(item => [item.date, item]));
    const first = product.created.slice(0, 10);
    const stock = stocks(product.id)[0]?.total ?? 0;
    const orders = incoming(product.id);
    if (productId === null && location && !stocks(product.id).length && !orders.length) return null;
    let dailyBalance = openings(product.id)[0]?.total ?? 0;
    const samples = [];
    const balances = [];
    for (const date of dates) {
      const item = activity.get(date);
      dailyBalance += item?.delta ?? 0;
      if (date < first) continue;
      samples.push(item?.demand ?? 0);
      balances.push(dailyBalance);
    }
    const demand = samples.reduce((sum, value) => sum + value, 0);
    const days = samples.length;
    const recent = samples.slice(-28);
    const average = recent.length ? recent.reduce((sum, value) => sum + value, 0) / recent.length : 0;
    const deviation = recent.length > 1
      ? Math.sqrt(recent.reduce((sum, value) => sum + (value - average) ** 2, 0) / (recent.length - 1)) : 0;
    const sufficient = recent.length === 28;
    const safety = sufficient ? Math.ceil(1.645 * deviation * Math.sqrt(product.lead)) : null;
    const reorder = Math.max(product.minimum, sufficient ? Math.ceil(average * product.lead + safety) : 0);
    const target = sufficient ? Math.max(reorder, Math.ceil(average * (product.lead + 14) + safety)) : reorder;
    const deadline = day(offset(date, product.lead));
    const pending = orders.reduce((sum, row) => sum + row.quantity, 0);
    const timely = orders.filter(row => row.due >= end && row.due <= deadline).reduce((sum, row) => sum + row.quantity, 0);
    const overdue = orders.filter(row => row.due < end).reduce((sum, row) => sum + row.quantity, 0);
    const averageStock = days ? balances.reduce((sum, value) => sum + value, 0) / days : 0;
    const position = stock + timely;
    const suggestion = position <= reorder ? Math.max(0, target - position) : 0;
    const low = stock <= reorder;
    const risk = (average > 0 && stock < average * product.lead) || (stock === 0 && reorder > 0);
    return {
      sku: product.sku, name: product.name, unit: product.unit_name, supplier: product.supplier_name, unitCost:product.cost,
      lead: product.lead, leadEstimated: !product.supplier, supplierId: product.supplier, id: product.id, stock, minimum:product.minimum, pending, timely, overdue, days, demand,
      average, averageStock, turnover: averageStock > 0 ? demand / averageStock : null,
      usageValue: demand / 1000 * (product.cost / 100), stockValue: stock / 1000 * (product.cost / 100),
      safety, reorder, target, suggestion, low, risk, stagnant: days === 90 && demand === 0 && stock > 0,
      slow: days === 90 && demand > 0 && averageStock > 0 && demand / averageStock < 0.5,
      excess: sufficient && stock > 0 && stock > Math.max(target, average * 60),
      daily: samples.map((quantity, index) => ({ date: dates[dates.length - days + index], quantity }))
    };
  }).filter(Boolean).sort((a, b) => b.usageValue - a.usageValue || a.sku.localeCompare(b.sku));

  const total = results.reduce((sum, row) => sum + row.usageValue, 0);
  let cumulative = 0;
  for (const row of results) {
    row.abc = row.usageValue === 0 ? '—' : cumulative / total < .8 ? 'A' : cumulative / total < .95 ? 'B' : 'C';
    cumulative += row.usageValue;
  }
  if (dbMap.size > 64) dbMap.clear();
  dbMap.set(cacheKey, { fp, result: results });
  return results;
}

export function parseCSV(input) {
  const text = input.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [], field = '', state = 'start';
  for (let i = 0; i <= text.length; i++) {
    const char = text[i] ?? '\n';
    if (state === 'quoted') {
      if (i === text.length) throw new InputError('Hay una comilla abierta en el CSV.');
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') state = 'closed';
      else field += char;
    } else if (char === ',' || char === '\n') {
      row.push(field);
      field = '';
      state = 'start';
      if (char === '\n') {
        if (row.some(value => value !== '')) rows.push(row);
        row = [];
      }
    } else if (char === '"' && state === 'start') state = 'quoted';
    else {
      if (state === 'closed' || char === '"') throw new InputError(`Comillas inválidas en el registro ${rows.length + 1}.`);
      field += char;
      state = 'plain';
    }
  }
  return rows;
}

export const importHeader = ['sku','name','category','unit','supplier','barcode','cost','minimum'];

export function importProducts(db, text) {
  const [header, ...records] = parseCSV(text);
  if (header?.length !== importHeader.length || !importHeader.every((column,index)=>header[index] === column)) {
    throw new InputError('Usa los encabezados exactos de la plantilla CSV.');
  }
  if (!records.length || records.length > 1000) throw new InputError('El CSV debe incluir entre 1 y 1,000 productos.');
  const ids = Object.fromEntries(['categories','units','suppliers'].map(table => [table, new Map(all(db, `SELECT id,name FROM ${table}`)
    .map(row => [row.name.toLocaleLowerCase('es'), row]))]));
  const skus = new Set(all(db, 'SELECT sku FROM products').map(row => row.sku));
  const barcodes = new Set(all(db, 'SELECT barcode FROM products WHERE barcode IS NOT NULL').map(row => row.barcode));
  const errors = [];
  const rows = [];
  for (const [index, record] of records.entries()) {
    try {
      if (record.length !== importHeader.length) throw new InputError('Número de columnas incorrecto.');
      const [sku, name, category, unit, supplier, barcode, cost, minimum] = record.map(cell => cell.trim());
      const key = sku.normalize('NFC').toUpperCase();
      if (!sku || key.length > 64 || !name || name.length > 120 || barcode.length > 64 ||
          /[\u0000-\u001f\u007f]/u.test(sku + name + barcode)) throw new InputError('Revisa SKU, nombre o código de barras.');
      if (skus.has(key)) throw new InputError(`SKU duplicado (${sku}).`);
      if (barcode && barcodes.has(barcode)) throw new InputError('Código de barras duplicado.');
      const categoryMatch = ids.categories.get(category.normalize('NFC').toLocaleLowerCase('es'));
      const unitMatch = ids.units.get(unit.normalize('NFC').toLocaleLowerCase('es'));
      const supplierMatch = ids.suppliers.get(supplier.normalize('NFC').toLocaleLowerCase('es'));
      if (!categoryMatch || !unitMatch || (supplier && !supplierMatch)) throw new InputError('Categoría, unidad o proveedor sin registrar.');
      decimal(cost, 'Costo', 2, true);
      decimal(minimum, 'Mínimo', 3, true);
      skus.add(key);
      if (barcode) barcodes.add(barcode);
      rows.push({ sku, name, category: categoryMatch.id, unit: unitMatch.id, supplier: supplierMatch?.id ?? '', barcode, cost, minimum,
        categoryName:categoryMatch.name, unitName:unitMatch.name, supplierName:supplierMatch?.name ?? '' });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      errors.push(`Registro ${index + 1}: ${error.message}`);
    }
  }
  return { rows, errors };
}

export function csv(rows) {
  return '\uFEFF' + rows.map(row => row.map(value => {
    let cell = String(value ?? '');
    if (typeof value === 'string' && /^\s*[=+\-@\t\r]/u.test(cell)) cell = "'" + cell;
    return '"' + cell.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n') + '\r\n';
}

export function stockRows(db) {
  return all(db, `SELECT s.*,p.sku,p.name,p.barcode,u.name AS unit,l.place
    FROM stock s JOIN products p ON p.id=s.product JOIN units u ON u.id=p.unit
    JOIN (${locationsQuery}) l ON l.id=s.location ORDER BY p.sku,l.place`);
}

export function paginate(rows, pageParam, perPage = 50) {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const raw = Number(pageParam);
  const page = Number.isSafeInteger(raw) && raw >= 1 ? Math.min(raw, totalPages) : 1;
  const start = (page - 1) * perPage;
  const end = Math.min(start + perPage, total);
  return { page, totalPages, total, start, end, slice: rows.slice(start, end) };
}

export function lookupProducts(db, query, location = 0, limit = 10) {
  const clean = String(query ?? '').trim();
  if (!clean || clean.length > 120) return { exact: false, data: [] };
  const upper = clean.normalize('NFC').toUpperCase();
  const stockSql = location > 0
    ? `COALESCE((SELECT balance FROM ledger WHERE product=p.id AND location=? ORDER BY id DESC LIMIT 1),0) AS balance,
       COALESCE((SELECT id FROM ledger WHERE product=p.id AND location=? ORDER BY id DESC LIMIT 1),0) AS version`
    : `COALESCE((SELECT SUM(balance) FROM stock WHERE product=p.id),0) AS balance, 0 AS version`;
  const stockArgs = location > 0 ? [location, location] : [];
  const exact = all(db, `SELECT p.id,p.sku,p.name,p.barcode,u.name AS unit,c.name AS category,${stockSql}
    FROM products p JOIN units u ON u.id=p.unit JOIN categories c ON c.id=p.category
    WHERE p.barcode=? OR p.sku=? ORDER BY p.sku LIMIT ?`, ...stockArgs, clean, upper, limit);
  if (exact.length) return { exact: true, data: exact };
  const pattern = `%${clean.replace(/[\\%_]/g, '\\$&')}%`;
  const partial = all(db, `SELECT p.id,p.sku,p.name,p.barcode,u.name AS unit,c.name AS category,${stockSql}
    FROM products p JOIN units u ON u.id=p.unit JOIN categories c ON c.id=p.category
    WHERE p.sku LIKE ? ESCAPE '\\' OR p.barcode LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\'
    ORDER BY p.sku LIMIT ?`, ...stockArgs, pattern, pattern, pattern, limit);
  return { exact: false, data: partial };
}

export function supplierReplenishmentGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (row.suggestion <= 0 || !row.supplierId) continue;
    let group = groups.get(row.supplierId);
    if (!group) {
      group = { supplierId: row.supplierId, supplier: row.supplier, skuCount: 0, riskCount: 0, totalCostCents: 0n, items: [] };
      groups.set(row.supplierId, group);
    }
    group.skuCount++;
    if (row.risk) group.riskCount++;
    group.totalCostCents += (BigInt(row.suggestion) * BigInt(row.unitCost) + 999n) / 1000n;
    group.items.push(row);
  }
  return [...groups.values()].sort((a, b) => b.riskCount - a.riskCount || Number(b.totalCostCents - a.totalCostCents) || a.supplier.localeCompare(b.supplier));
}

export function locationCountSheet(db, location, search = '', hideZero = false, limit = 50) {
  const clean = String(search ?? '').trim().toLocaleLowerCase('es');
  const rows = all(db, `SELECT p.id,p.sku,p.name,p.barcode,p.tracking_mode,p.allocation_policy,u.name AS unit,
    COALESCE(s.balance,0) AS balance, COALESCE(s.version,0) AS version
    FROM products p JOIN units u ON u.id=p.unit
    LEFT JOIN stock s ON s.product=p.id AND s.location=?
    ORDER BY CASE WHEN COALESCE(s.balance,0)>0 THEN 0 ELSE 1 END, p.sku`, location);
  return rows.filter(row =>
    (!hideZero || row.balance > 0) &&
    (!clean || [row.sku, row.name, row.barcode].some(v => v?.toLocaleLowerCase('es').includes(clean)))
  ).slice(0, limit);
}

export const stockCSV = db => csv([
  ['SKU','Producto','Ubicación','Unidad','Existencias'],
  ...stockRows(db).map(row => [row.sku,row.name,row.place,row.unit,Number(displayQty(row.balance))])
]);
