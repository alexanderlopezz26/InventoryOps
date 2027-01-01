import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { applyTraceabilityInbound, applyTraceabilityOutbound } from './traceability.mjs';

export const SCHEMA_VERSION = 2;

export class InputError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

export const now = () => new Date().toISOString();
export const day = (date = new Date()) => date.toISOString().slice(0, 10);
export const offset = (date, days) => new Date(new Date(date).getTime() + days * 86400000);
export const digest = value => createHash('sha256').update(value).digest('hex');
export const key = () => randomBytes(24).toString('hex');
export const displayQty = value => String(value / 1000);
const passwordOptions = { N:2**15, r:8, p:3, maxmem:48*1024*1024 };

export function str(value, label, max = 120, optional = false) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((!optional && !clean) || clean.length > max || /[\u0000-\u001f\u007f]/u.test(clean)) {
    throw new InputError(`${label} debe contener ${optional ? 'hasta' : 'entre 1 y'} ${max} caracteres válidos.`);
  }
  return clean;
}

export function integer(value, label, min = 1, max = 2147483647) {
  const number = /^[0-9]+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new InputError(`${label} debe estar entre ${min} y ${max}.`);
  }
  return number;
}

export function decimal(value, label, digits = 3, allowZero = false) {
  const input = String(value ?? '').trim().replace(',', '.');
  if (!new RegExp(`^[0-9]{1,9}(?:\\.[0-9]{1,${digits}})?$`).test(input)) {
    throw new InputError(`${label} requiere hasta ${digits} decimales.`);
  }
  const [whole, fraction = ''] = input.split('.');
  const total = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0'));
  if (!allowZero && total === 0) throw new InputError(`${label} debe ser mayor que cero.`);
  return total;
}

export function realNumber(value, label, min, max, fallback = null) {
  if ((value === undefined || value === null || String(value).trim() === '') && fallback !== null) return fallback;
  const n = Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new InputError(`${label} debe estar entre ${min} y ${max}.`);
  }
  return n;
}

function validDaysList(value, fallback = '1,2,3,4,5') {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  const days = [...new Set(raw.split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b);
  if (!days.length) throw new InputError('Selecciona al menos un día de la semana (1=Lun .. 7=Dom).');
  return days.join(',');
}

function validCurrency(value, fallback = 'MXN') {
  const clean = str(String(value ?? '').trim().toUpperCase(), 'Moneda', 8, true) || fallback;
  if (!/^[A-Z]{3}$/.test(clean)) throw new InputError('La moneda debe usar código ISO de 3 letras (ej. MXN, USD, EUR).');
  return clean;
}

export function credentials(value) {
  if (typeof value !== 'string' || value.length < 14 || value.length > 128) {
    throw new InputError('Usa una contraseña de 14 a 128 caracteres.');
  }
  const salt = key();
  return 'scrypt-v1:' + salt + ':' + scryptSync(value, salt, 64, passwordOptions).toString('hex');
}

export function checkPassword(value, encoded) {
  const match = encoded?.match(/^scrypt-v1:([a-f0-9]{48}):([a-f0-9]{128})$/);
  const [,salt,hash] = match ?? [null,'0'.repeat(48),'0'.repeat(128)];
  return typeof value === 'string' && value.length <= 128 &&
    timingSafeEqual(scryptSync(value, salt, 64, passwordOptions), Buffer.from(hash, 'hex')) && Boolean(match);
}

const stmtCache = new WeakMap();

function prepared(db, sql) {
  let map = stmtCache.get(db);
  if (!map) {
    map = new Map();
    stmtCache.set(db, map);
  }
  let stmt = map.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    if (map.size > 256) map.clear();
    map.set(sql, stmt);
  }
  return stmt;
}

function ensureStockCurrent(db) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stock_current'").get();
  if (exists) return;
  db.exec(`
    CREATE INDEX IF NOT EXISTS order_lines_product ON order_lines(product);
    CREATE INDEX IF NOT EXISTS orders_open_loc ON orders(closed,location);
    CREATE TABLE stock_current (
      product INTEGER NOT NULL REFERENCES products(id),
      location INTEGER NOT NULL REFERENCES locations(id),
      balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000),
      version INTEGER NOT NULL,
      PRIMARY KEY(product,location)
    ) STRICT;
    CREATE INDEX stock_current_loc ON stock_current(location,product);
    INSERT INTO stock_current(product,location,balance,version)
      SELECT l.product,l.location,l.balance,l.id FROM ledger l
      JOIN (SELECT MAX(id) AS id FROM ledger GROUP BY product,location) latest ON latest.id=l.id;
    CREATE TRIGGER ledger_sync_stock_current AFTER INSERT ON ledger BEGIN
      INSERT INTO stock_current(product,location,balance,version)
      VALUES (NEW.product,NEW.location,NEW.balance,NEW.id)
      ON CONFLICT(product,location) DO UPDATE SET balance=excluded.balance, version=excluded.version;
    END;
    DROP VIEW IF EXISTS stock;
    CREATE VIEW stock AS SELECT product,location,balance,version FROM stock_current;
  `);
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(col => col.name === column);
}

function addColumnIfMissing(db, table, column, definition) {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrateV1ToV2(db) {
  ensureStockCurrent(db);
  addColumnIfMissing(db, 'suppliers', 'lead_std_days', 'REAL NOT NULL DEFAULT 0 CHECK (lead_std_days >= 0)');
  addColumnIfMissing(db, 'suppliers', 'currency', "TEXT NOT NULL DEFAULT 'MXN'");
  addColumnIfMissing(db, 'suppliers', 'order_days', "TEXT NOT NULL DEFAULT '1,2,3,4,5'");
  addColumnIfMissing(db, 'suppliers', 'delivery_days', "TEXT NOT NULL DEFAULT '1,2,3,4,5'");
  addColumnIfMissing(db, 'suppliers', 'payment_terms', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'suppliers', 'contact_note', "TEXT NOT NULL DEFAULT ''");

  addColumnIfMissing(db, 'locations', 'zone', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'locations', 'aisle', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'locations', 'rack', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'locations', 'position', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'locations', 'location_type', "TEXT NOT NULL DEFAULT 'storage' CHECK (location_type IN ('storage','receiving','picking','staging','quarantine'))");
  addColumnIfMissing(db, 'locations', 'capacity', 'INTEGER CHECK (capacity IS NULL OR capacity >= 0)');

  addColumnIfMissing(db, 'products', 'tracking_mode', "TEXT NOT NULL DEFAULT 'none' CHECK (tracking_mode IN ('none','lot','serial'))");
  addColumnIfMissing(db, 'products', 'allocation_policy', "TEXT NOT NULL DEFAULT 'FIFO' CHECK (allocation_policy IN ('FIFO','FEFO'))");
  addColumnIfMissing(db, 'products', 'shelf_life_days', 'INTEGER CHECK (shelf_life_days IS NULL OR shelf_life_days BETWEEN 1 AND 3650)');
  addColumnIfMissing(db, 'products', 'priority', "TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical','high','normal','low'))");
  addColumnIfMissing(db, 'products', 'service_level', 'REAL NOT NULL DEFAULT 0.95 CHECK (service_level BETWEEN 0.50 AND 0.999)');
  addColumnIfMissing(db, 'products', 'storage_units', 'REAL NOT NULL DEFAULT 1.0 CHECK (storage_units > 0)');

  addColumnIfMissing(db, 'orders', 'currency', "TEXT NOT NULL DEFAULT 'MXN'");
  addColumnIfMissing(db, 'orders', 'status_note', "TEXT NOT NULL DEFAULT ''");

  addColumnIfMissing(db, 'order_lines', 'unit_cost', 'INTEGER CHECK(unit_cost IS NULL OR unit_cost >= 0)');
  addColumnIfMissing(db, 'order_lines', 'rejected', 'INTEGER NOT NULL DEFAULT 0 CHECK(rejected >= 0)');
  addColumnIfMissing(db, 'order_lines', 'discrepancy_note', "TEXT NOT NULL DEFAULT ''");

  db.exec(`
    CREATE TABLE IF NOT EXISTS lots (
      id INTEGER PRIMARY KEY,
      product INTEGER NOT NULL REFERENCES products(id),
      lot_code TEXT NOT NULL COLLATE NOCASE,
      mfg_date TEXT,
      expiry_date TEXT,
      created_at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      UNIQUE(product, lot_code)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS lots_product_expiry ON lots(product, expiry_date);

    CREATE TABLE IF NOT EXISTS lot_ledger (
      id INTEGER PRIMARY KEY,
      ledger_id INTEGER NOT NULL REFERENCES ledger(id),
      operation INTEGER NOT NULL REFERENCES operations(id),
      product INTEGER NOT NULL REFERENCES products(id),
      location INTEGER NOT NULL REFERENCES locations(id),
      lot_id INTEGER NOT NULL REFERENCES lots(id),
      delta INTEGER NOT NULL,
      balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS lot_ledger_triple ON lot_ledger(product, location, lot_id, id DESC);
    CREATE INDEX IF NOT EXISTS lot_ledger_op ON lot_ledger(operation);

    CREATE TABLE IF NOT EXISTS lot_stock_current (
      product INTEGER NOT NULL REFERENCES products(id),
      location INTEGER NOT NULL REFERENCES locations(id),
      lot_id INTEGER NOT NULL REFERENCES lots(id),
      balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000),
      version INTEGER NOT NULL,
      PRIMARY KEY(product, location, lot_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS lot_stock_loc ON lot_stock_current(location, product);

    CREATE TRIGGER IF NOT EXISTS lot_ledger_no_update BEFORE UPDATE ON lot_ledger BEGIN SELECT RAISE(ABORT,'immutable lot ledger'); END;
    CREATE TRIGGER IF NOT EXISTS lot_ledger_no_delete BEFORE DELETE ON lot_ledger BEGIN SELECT RAISE(ABORT,'immutable lot ledger'); END;
    CREATE TRIGGER IF NOT EXISTS lot_ledger_sync_current AFTER INSERT ON lot_ledger BEGIN
      INSERT INTO lot_stock_current(product,location,lot_id,balance,version)
      VALUES (NEW.product,NEW.location,NEW.lot_id,NEW.balance,NEW.id)
      ON CONFLICT(product,location,lot_id) DO UPDATE SET balance=excluded.balance, version=excluded.version;
    END;

    CREATE TABLE IF NOT EXISTS serials (
      id INTEGER PRIMARY KEY,
      product INTEGER NOT NULL REFERENCES products(id),
      serial_code TEXT NOT NULL COLLATE NOCASE,
      lot_id INTEGER REFERENCES lots(id),
      location INTEGER REFERENCES locations(id),
      status TEXT NOT NULL CHECK(status IN ('in_stock','shipped','returned','quarantined','adjusted_out')),
      mfg_date TEXT,
      expiry_date TEXT,
      last_operation INTEGER NOT NULL REFERENCES operations(id),
      UNIQUE(product, serial_code)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS serials_prod_loc ON serials(product, location, status);

    CREATE TABLE IF NOT EXISTS serial_events (
      id INTEGER PRIMARY KEY,
      serial_id INTEGER NOT NULL REFERENCES serials(id),
      operation INTEGER NOT NULL REFERENCES operations(id),
      ledger_id INTEGER NOT NULL REFERENCES ledger(id),
      from_location INTEGER REFERENCES locations(id),
      to_location INTEGER REFERENCES locations(id),
      status TEXT NOT NULL,
      at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS serial_events_serial ON serial_events(serial_id, id DESC);
    CREATE TRIGGER IF NOT EXISTS serial_events_no_update BEFORE UPDATE ON serial_events BEGIN SELECT RAISE(ABORT,'immutable serial audit'); END;
    CREATE TRIGGER IF NOT EXISTS serial_events_no_delete BEFORE DELETE ON serial_events BEGIN SELECT RAISE(ABORT,'immutable serial audit'); END;

    CREATE TABLE IF NOT EXISTS supplier_products (
      id INTEGER PRIMARY KEY,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      supplier_sku TEXT NOT NULL DEFAULT '',
      unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
      currency TEXT NOT NULL DEFAULT 'MXN',
      moq INTEGER NOT NULL DEFAULT 1000 CHECK(moq >= 0),
      pack_multiple INTEGER NOT NULL DEFAULT 1000 CHECK(pack_multiple >= 1),
      lead_days INTEGER NOT NULL CHECK(lead_days BETWEEN 1 AND 365),
      lead_std_days REAL NOT NULL DEFAULT 0 CHECK(lead_std_days >= 0),
      preferred INTEGER NOT NULL DEFAULT 0 CHECK(preferred IN (0,1)),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      UNIQUE(supplier_id, product_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS supplier_products_prod ON supplier_products(product_id, active);

    CREATE TABLE IF NOT EXISTS cycle_count_policies (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      scope_type TEXT NOT NULL CHECK(scope_type IN ('all','abc','category','location')),
      scope_value TEXT NOT NULL DEFAULT '',
      frequency_days INTEGER NOT NULL CHECK(frequency_days BETWEEN 1 AND 365),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      last_run_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS pick_orders (
      id INTEGER PRIMARY KEY,
      reference TEXT NOT NULL COLLATE NOCASE UNIQUE,
      location INTEGER NOT NULL REFERENCES locations(id),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','picking','packed','dispatched','cancelled')),
      priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('critical','high','normal','low')),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      dispatch_operation INTEGER REFERENCES operations(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pick_orders_status ON pick_orders(status, location);

    CREATE TABLE IF NOT EXISTS pick_lines (
      id INTEGER PRIMARY KEY,
      pick_order_id INTEGER NOT NULL REFERENCES pick_orders(id),
      product INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      picked INTEGER NOT NULL DEFAULT 0 CHECK(picked BETWEEN 0 AND quantity),
      lot_id INTEGER REFERENCES lots(id),
      UNIQUE(pick_order_id, product)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS replenishment_approvals (
      id INTEGER PRIMARY KEY,
      product INTEGER NOT NULL REFERENCES products(id),
      supplier INTEGER REFERENCES suppliers(id),
      location INTEGER NOT NULL REFERENCES locations(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      unit_cost INTEGER NOT NULL CHECK(unit_cost >= 0),
      currency TEXT NOT NULL DEFAULT 'MXN',
      order_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','ordered','rejected')),
      reason TEXT NOT NULL DEFAULT '',
      constraints_json TEXT NOT NULL DEFAULT '[]',
      policy TEXT NOT NULL DEFAULT 'risk_first',
      order_id INTEGER REFERENCES orders(id),
      actor INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      decided_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS replenishment_approvals_status ON replenishment_approvals(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS integration_profiles (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      connector_type TEXT NOT NULL CHECK(connector_type IN ('csv','excel_xml','rest_api','odoo','erpnext','pos_sales')),
      direction TEXT NOT NULL CHECK(direction IN ('import','export','bidirectional')),
      mapping_json TEXT NOT NULL DEFAULT '{}',
      config_json TEXT NOT NULL DEFAULT '{}',
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS integration_runs (
      id INTEGER PRIMARY KEY,
      profile_id INTEGER REFERENCES integration_profiles(id),
      connector_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('validated','completed','failed','recovered')),
      total_rows INTEGER NOT NULL DEFAULT 0,
      imported_rows INTEGER NOT NULL DEFAULT 0,
      skipped_duplicates INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      payload_hash TEXT NOT NULL DEFAULT '',
      summary_json TEXT NOT NULL DEFAULT '{}',
      error_log TEXT NOT NULL DEFAULT '',
      retry_payload TEXT NOT NULL DEFAULT '',
      mapping_json TEXT NOT NULL DEFAULT '{}',
      mode TEXT NOT NULL DEFAULT 'catalog',
      recovered_by_run INTEGER,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      actor INTEGER NOT NULL REFERENCES users(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS integration_runs_profile ON integration_runs(profile_id, id DESC);
  `);
}

function ensureV2Extensions(db) {
  addColumnIfMissing(db, 'integration_runs', 'retry_payload', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, 'integration_runs', 'mapping_json', "TEXT NOT NULL DEFAULT '{}'");
  addColumnIfMissing(db, 'integration_runs', 'mode', "TEXT NOT NULL DEFAULT 'catalog'");
  addColumnIfMissing(db, 'integration_runs', 'recovered_by_run', 'INTEGER');
}

export function open(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32000');
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) {
      db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
      db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
    } else if (version === 1) {
      migrateV1ToV2(db);
      db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
    } else if (version === SCHEMA_VERSION) {
      ensureV2Extensions(db);
    } else {
      throw new Error('Versión de base de datos incompatible.');
    }
  });
  return db;
}

export const all = (db, sql, ...args) => prepared(db, sql).all(...args);
export const one = (db, sql, ...args) => prepared(db, sql).get(...args);
export const run = (db, sql, ...args) => prepared(db, sql).run(...args);

export function transaction(db, work) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT inventory_operation' : 'BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec(nested ? 'RELEASE inventory_operation' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO inventory_operation; RELEASE inventory_operation' : 'ROLLBACK');
    throw error;
  }
}

const named = {
  categories: 'Categoría', units: 'Unidad', suppliers: 'Proveedor',
  warehouses: 'Almacén', locations: 'Ubicación'
};

export function reference(db, table, value, label = named[table]) {
  const id = integer(value, label);
  if (!one(db, `SELECT 1 FROM ${table} WHERE id=?`, id)) throw new InputError(`${label} no existe.`);
  return id;
}

export function balance(db, product, location) {
  return one(db, 'SELECT balance,id AS version FROM ledger WHERE product=? AND location=? ORDER BY id DESC LIMIT 1', product, location)
    ?? { balance: 0, version: 0 };
}

function post(db, operation, product, location, change, count = null, line = null) {
  const current = balance(db, product, location).balance;
  const next = current + change;
  if (next < 0) throw new InputError(`Existencias insuficientes. Disponible: ${displayQty(current)}.`, 409);
  if (next > 1000000000000) throw new InputError('El saldo supera el máximo admitido.');
  return run(db, 'INSERT INTO ledger(operation,product,location,delta,balance,prior,counted,order_line) VALUES(?,?,?,?,?,?,?,?)',
    operation, product, location, change, next, count === null ? null : current, count, line).lastInsertRowid;
}

function saveProduct(db, input, time) {
  const barcode = str(input.barcode, 'Código de barras', 64, true) || null;
  const trackingMode = str(input.tracking_mode ?? 'none', 'Modo de trazabilidad', 16, true) || 'none';
  if (!['none', 'lot', 'serial'].includes(trackingMode)) throw new InputError('Modo de trazabilidad inválido.');
  const allocationPolicy = str((input.allocation_policy ?? 'FIFO').toUpperCase(), 'Política de salida', 8, true) || 'FIFO';
  if (!['FIFO', 'FEFO'].includes(allocationPolicy)) throw new InputError('Política de salida inválida (usa FIFO o FEFO).');
  const shelfLife = String(input.shelf_life_days ?? '').trim()
    ? integer(input.shelf_life_days, 'Vida útil en días', 1, 3650)
    : null;
  const priority = str(input.priority ?? 'normal', 'Prioridad', 16, true) || 'normal';
  if (!['critical', 'high', 'normal', 'low'].includes(priority)) throw new InputError('Prioridad inválida.');
  const serviceLevel = realNumber(input.service_level, 'Nivel de servicio', 0.50, 0.999, 0.95);
  const storageUnits = realNumber(input.storage_units, 'Unidades de almacenamiento', 0.001, 10000, 1.0);

  const values = [
    str(String(input.sku ?? '').trim().normalize('NFC').toUpperCase(), 'SKU', 64), str(input.name, 'Nombre'),
    reference(db, 'categories', input.category), reference(db, 'units', input.unit),
    input.supplier ? reference(db, 'suppliers', input.supplier) : null, barcode,
    decimal(input.cost, 'Costo unitario', 2, true), decimal(input.minimum, 'Mínimo', 3, true),
    trackingMode, allocationPolicy, shelfLife, priority, serviceLevel, storageUnits
  ];
  if (!input.id) {
    return run(db, `INSERT INTO products(sku,name,category,unit,supplier,barcode,cost,minimum,
      tracking_mode,allocation_policy,shelf_life_days,priority,service_level,storage_units,created)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...values, time).lastInsertRowid;
  }
  const id = reference(db, 'products', input.id, 'Producto');
  const previous = one(db, 'SELECT unit FROM products WHERE id=?', id);
  if (previous.unit !== values[3] && (one(db, 'SELECT 1 FROM ledger WHERE product=? LIMIT 1', id)
      || one(db, 'SELECT 1 FROM order_lines WHERE product=? LIMIT 1', id))) {
    throw new InputError('La unidad queda fija cuando el producto ya tiene operaciones.');
  }
  run(db, `UPDATE products SET sku=?, name=?, category=?, unit=?, supplier=?, barcode=?, cost=?, minimum=?,
    tracking_mode=?, allocation_policy=?, shelf_life_days=?, priority=?, service_level=?, storage_units=? WHERE id=?`,
    ...values, id);
  return id;
}

function saveMaster(db, input) {
  const kind = input.kind;
  if (!Object.hasOwn(named, kind)) throw new InputError('Catálogo inválido.');
  const name = str(input.name, 'Nombre').normalize('NFC');
  const id = input.id ? reference(db, kind, input.id) : null;
  const scope = kind === 'locations' ? reference(db, 'warehouses', input.warehouse) : null;
  const candidates = scope ? all(db, 'SELECT id,name FROM locations WHERE warehouse=?', scope)
    : all(db, `SELECT id,name FROM ${kind}`);
  if (candidates.some(row => row.id !== id && row.name.toLocaleLowerCase('es') === name.toLocaleLowerCase('es'))) {
    throw new InputError('Ya existe un registro con ese nombre.', 409);
  }
  if (kind === 'locations') {
    const warehouse = scope;
    if (id && one(db, 'SELECT warehouse FROM locations WHERE id=?', id).warehouse !== warehouse) {
      throw new InputError('Crea una nueva ubicación y usa una transferencia para cambiar de almacén.');
    }
    const zone = str(input.zone ?? '', 'Zona', 40, true);
    const aisle = str(input.aisle ?? '', 'Pasillo', 24, true);
    const rack = str(input.rack ?? '', 'Estante / Rack', 24, true);
    const position = str(input.position ?? '', 'Posición', 24, true);
    const locType = str(input.location_type ?? 'storage', 'Tipo de ubicación', 20, true) || 'storage';
    if (!['storage', 'receiving', 'picking', 'staging', 'quarantine'].includes(locType)) {
      throw new InputError('Tipo de ubicación inválido.');
    }
    const capacity = String(input.capacity ?? '').trim() ? decimal(input.capacity, 'Capacidad', 3, true) : null;
    if (!id) {
      return run(db, `INSERT INTO locations(name,warehouse,zone,aisle,rack,position,location_type,capacity)
        VALUES(?,?,?,?,?,?,?,?)`, name, warehouse, zone, aisle, rack, position, locType, capacity).lastInsertRowid;
    }
    run(db, `UPDATE locations SET name=?, zone=?, aisle=?, rack=?, position=?, location_type=?, capacity=? WHERE id=?`,
      name, zone, aisle, rack, position, locType, capacity, id);
    return id;
  }
  if (kind === 'suppliers') {
    const lead = integer(input.lead, 'Plazo en días', 1, 365);
    const leadStd = realNumber(input.lead_std_days, 'Variabilidad del plazo (días)', 0, 180, 0);
    const currency = validCurrency(input.currency, 'MXN');
    const orderDays = validDaysList(input.order_days, '1,2,3,4,5');
    const deliveryDays = validDaysList(input.delivery_days, '1,2,3,4,5');
    const paymentTerms = str(input.payment_terms ?? '', 'Condiciones de pago', 120, true);
    const contactNote = str(input.contact_note ?? '', 'Contacto / notas', 240, true);
    if (!id) {
      return run(db, `INSERT INTO suppliers(name,lead,lead_std_days,currency,order_days,delivery_days,payment_terms,contact_note)
        VALUES(?,?,?,?,?,?,?,?)`, name, lead, leadStd, currency, orderDays, deliveryDays, paymentTerms, contactNote).lastInsertRowid;
    }
    run(db, `UPDATE suppliers SET name=?,lead=?,lead_std_days=?,currency=?,order_days=?,delivery_days=?,payment_terms=?,contact_note=? WHERE id=?`,
      name, lead, leadStd, currency, orderDays, deliveryDays, paymentTerms, contactNote, id);
    return id;
  }
  if (!id) return run(db, `INSERT INTO ${kind}(name) VALUES(?)`, name).lastInsertRowid;
  run(db, `UPDATE ${kind} SET name=? WHERE id=?`, name, id);
  return id;
}

function saveSupplierProduct(db, input) {
  const supplierId = reference(db, 'suppliers', input.supplier_id, 'Proveedor');
  const productId = reference(db, 'products', input.product_id, 'Producto');
  const supplierSku = str(input.supplier_sku ?? '', 'SKU del proveedor', 64, true);
  const unitPrice = decimal(input.unit_price, 'Precio unitario', 2, true);
  const sup = one(db, 'SELECT lead, lead_std_days, currency FROM suppliers WHERE id=?', supplierId);
  const currency = validCurrency(input.currency, sup.currency || 'MXN');
  const moq = String(input.moq ?? '').trim() !== '' ? decimal(input.moq, 'MOQ', 3, true) : 1000;
  const packMultiple = String(input.pack_multiple ?? '').trim() !== '' ? decimal(input.pack_multiple, 'Múltiplo de empaque', 3, false) : 1000;
  const leadDays = String(input.lead_days ?? '').trim() !== '' ? integer(input.lead_days, 'Plazo en días', 1, 365) : sup.lead;
  const leadStd = realNumber(input.lead_std_days, 'Variabilidad del plazo', 0, 180, sup.lead_std_days ?? 0);
  const preferred = String(input.preferred ?? '0') === '1' ? 1 : 0;
  const active = String(input.active ?? '1') === '0' ? 0 : 1;
  if (preferred) {
    run(db, 'UPDATE supplier_products SET preferred=0 WHERE product_id=?', productId);
  }
  const existing = one(db, 'SELECT id FROM supplier_products WHERE supplier_id=? AND product_id=?', supplierId, productId);
  let id;
  if (existing) {
    run(db, `UPDATE supplier_products SET supplier_sku=?, unit_price=?, currency=?, moq=?, pack_multiple=?,
      lead_days=?, lead_std_days=?, preferred=?, active=? WHERE id=?`,
      supplierSku, unitPrice, currency, moq, packMultiple, leadDays, leadStd, preferred, active, existing.id);
    id = existing.id;
  } else {
    id = run(db, `INSERT INTO supplier_products(supplier_id,product_id,supplier_sku,unit_price,currency,moq,pack_multiple,lead_days,lead_std_days,preferred,active)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      supplierId, productId, supplierSku, unitPrice, currency, moq, packMultiple, leadDays, leadStd, preferred, active).lastInsertRowid;
  }
  if (preferred) {
    run(db, 'UPDATE products SET supplier=? WHERE id=?', supplierId, productId);
  }
  return id;
}

function saveCyclePolicy(db, input) {
  const name = str(input.name, 'Nombre de política', 100);
  const scopeType = str(input.scope_type ?? 'all', 'Alcance', 20);
  if (!['all', 'abc', 'category', 'location'].includes(scopeType)) throw new InputError('Alcance de conteo cíclico inválido.');
  const scopeValue = str(input.scope_value ?? '', 'Valor de alcance', 64, true);
  if (scopeType === 'abc' && !['A', 'B', 'C'].includes(scopeValue.toUpperCase())) {
    throw new InputError('Para alcance ABC indica A, B o C.');
  }
  const frequencyDays = integer(input.frequency_days, 'Frecuencia en días', 1, 365);
  const active = String(input.active ?? '1') === '0' ? 0 : 1;
  const normalizedVal = scopeType === 'abc' ? scopeValue.toUpperCase() : scopeValue;
  if (input.id) {
    const id = integer(input.id, 'Política');
    if (!one(db, 'SELECT 1 FROM cycle_count_policies WHERE id=?', id)) throw new InputError('La política no existe.', 404);
    run(db, 'UPDATE cycle_count_policies SET name=?, scope_type=?, scope_value=?, frequency_days=?, active=? WHERE id=?',
      name, scopeType, normalizedVal, frequencyDays, active, id);
    return id;
  }
  return run(db, 'INSERT INTO cycle_count_policies(name,scope_type,scope_value,frequency_days,active) VALUES(?,?,?,?,?)',
    name, scopeType, normalizedVal, frequencyDays, active).lastInsertRowid;
}

function move(db, operation, input, time) {
  const productId = reference(db, 'products', input.product, 'Producto');
  const product = one(db, 'SELECT * FROM products WHERE id=?', productId);
  const location = reference(db, 'locations', input.location);
  const kind = input.kind;
  if (kind === 'count') {
    const expected = integer(input.version, 'Versión del saldo', 0, Number.MAX_SAFE_INTEGER);
    const current = balance(db, productId, location);
    if (current.version !== expected) throw new InputError('El saldo cambió después de abrir el conteo. Consulta el nuevo saldo y vuelve a contar.', 409);
    const count = decimal(input.quantity, 'Conteo físico', 3, true);
    const delta = count - current.balance;
    const ledgerId = post(db, operation, productId, location, delta, count);
    if (input.lot_code && delta !== 0) {
      if (delta > 0) applyTraceabilityInbound(db, { ledgerId, operationId: operation, product, locationId: location, quantity: delta, input, time });
      else applyTraceabilityOutbound(db, { ledgerId, operationId: operation, product, locationId: location, quantity: -delta, kind: 'adjust_out', input, time });
    }
    return productId;
  }
  const quantity = decimal(input.quantity, 'Cantidad');
  if (['in', 'return_in', 'adjust_in'].includes(kind)) {
    const ledgerId = post(db, operation, productId, location, quantity);
    applyTraceabilityInbound(db, { ledgerId, operationId: operation, product, locationId: location, quantity, input, time });
  } else if (['out', 'return_out', 'adjust_out'].includes(kind)) {
    const ledgerId = post(db, operation, productId, location, -quantity);
    applyTraceabilityOutbound(db, { ledgerId, operationId: operation, product, locationId: location, quantity, kind, input, time });
  } else if (kind === 'transfer') {
    const destination = reference(db, 'locations', input.destination, 'Destino');
    if (destination === location) throw new InputError('Selecciona ubicaciones distintas.');
    const srcLedgerId = post(db, operation, productId, location, -quantity);
    const dstLedgerId = post(db, operation, productId, destination, quantity);
    applyTraceabilityOutbound(db, {
      ledgerId: srcLedgerId, destLedgerId: dstLedgerId, operationId: operation,
      product, locationId: location, destinationId: destination, quantity, kind: 'transfer', input, time
    });
  } else throw new InputError('Tipo de movimiento inválido.');
  return productId;
}

function purchase(db, input) {
  const supplier = reference(db, 'suppliers', input.supplier);
  const supRow = one(db, 'SELECT lead, currency FROM suppliers WHERE id=?', supplier);
  const location = reference(db, 'locations', input.location);
  const due = str(input.due, 'Fecha esperada', 10, true) || day(offset(now(), supRow.lead));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(Date.parse(due)) || day(new Date(due)) !== due || due < day()) {
    throw new InputError('La fecha esperada debe ser válida y no anterior a hoy (UTC).');
  }
  const items = (input.lines ?? []).filter(line => line.product || line.quantity);
  if (items.length < 1 || items.length > 100) throw new InputError('Incluye entre 1 y 100 renglones.');
  const lines = items.map(line => {
    const prodId = reference(db, 'products', line.product, 'Producto');
    const qty = decimal(line.quantity, 'Cantidad solicitada');
    const sp = one(db, 'SELECT unit_price FROM supplier_products WHERE supplier_id=? AND product_id=? AND active=1', supplier, prodId);
    const fallbackCost = one(db, 'SELECT cost FROM products WHERE id=?', prodId).cost;
    const unitCost = line.unit_cost !== undefined && String(line.unit_cost).trim() !== ''
      ? decimal(line.unit_cost, 'Costo unitario', 2, true)
      : (sp ? sp.unit_price : fallbackCost);
    return [prodId, qty, unitCost];
  });
  if (new Set(lines.map(line => line[0])).size !== lines.length) throw new InputError('Agrupa las cantidades del mismo producto en un renglón.');
  const currency = validCurrency(input.currency, supRow.currency || 'MXN');
  const id = run(db, 'INSERT INTO orders(supplier,location,created,due,note,currency) VALUES(?,?,?,?,?,?)',
    supplier, location, now(), due, str(input.note, 'Referencia', 240, true), currency).lastInsertRowid;
  for (const [product, quantity, unitCost] of lines) {
    run(db, 'INSERT INTO order_lines(order_id,product,quantity,unit_cost) VALUES(?,?,?,?)', id, product, quantity, unitCost);
  }
  return id;
}

function receipt(db, operation, input, time) {
  const line = one(db, `SELECT l.*,o.closed,o.location FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE l.id=?`,
    integer(input.line, 'Renglón'));
  if (!line || line.closed) throw new InputError('El renglón no pertenece a una orden abierta.', 409);
  const quantity = decimal(input.quantity, 'Cantidad recibida');
  if (quantity > line.quantity - line.received) throw new InputError('La recepción supera la cantidad pendiente.', 409);
  const rejected = String(input.rejected ?? '').trim() !== '' ? decimal(input.rejected, 'Cantidad rechazada', 3, true) : 0;
  const discrepancyNote = str(input.discrepancy_note ?? '', 'Nota de diferencia', 240, true);
  const ledgerId = post(db, operation, line.product, line.location, quantity, null, line.id);
  const product = one(db, 'SELECT * FROM products WHERE id=?', line.product);
  applyTraceabilityInbound(db, { ledgerId, operationId: operation, product, locationId: line.location, quantity, input, time });
  run(db, `UPDATE order_lines SET received=received+?, rejected=rejected+?,
    discrepancy_note=CASE WHEN ?!='' THEN ? ELSE discrepancy_note END WHERE id=?`,
    quantity, rejected, discrepancyNote, discrepancyNote, line.id);
  return line.id;
}

function batchCount(db, operation, input) {
  const location = reference(db, 'locations', input.location);
  const raw = (input.counts ?? []).filter(item => String(item.quantity ?? '').trim() !== '');
  if (raw.length < 1 || raw.length > 100) throw new InputError('Captura entre 1 y 100 conteos físicos.');
  const seen = new Set();
  for (const item of raw) {
    const product = reference(db, 'products', item.product, 'Producto');
    if (seen.has(product)) throw new InputError('Incluye cada producto una sola vez en el conteo por lote.');
    seen.add(product);
    const expected = integer(item.version, 'Versión del saldo', 0, Number.MAX_SAFE_INTEGER);
    const current = balance(db, product, location);
    if (current.version !== expected) {
      const sku = one(db, 'SELECT sku FROM products WHERE id=?', product)?.sku ?? `#${product}`;
      throw new InputError(`El saldo de ${sku} cambió después de abrir el conteo. Recarga la hoja y vuelve a contar.`, 409);
    }
    const count = decimal(item.quantity, 'Conteo físico', 3, true);
    post(db, operation, product, location, count - current.balance, count);
  }
  return location;
}

function createPickOrder(db, input, time) {
  const location = reference(db, 'locations', input.location);
  const refCode = str(input.reference || `PK-${Date.now().toString(36).toUpperCase()}`, 'Referencia de pedido', 64);
  const priority = str(input.priority ?? 'normal', 'Prioridad', 16, true) || 'normal';
  if (!['critical', 'high', 'normal', 'low'].includes(priority)) throw new InputError('Prioridad inválida.');
  const items = (input.lines ?? []).filter(line => line.product || line.quantity);
  if (items.length < 1 || items.length > 100) throw new InputError('Incluye entre 1 y 100 renglones de surtido.');
  const lines = items.map(line => [reference(db, 'products', line.product, 'Producto'), decimal(line.quantity, 'Cantidad solicitada')]);
  if (new Set(lines.map(l => l[0])).size !== lines.length) throw new InputError('Agrupa las cantidades del mismo producto en un renglón.');
  const id = run(db, `INSERT INTO pick_orders(reference,location,status,priority,note,created_at,updated_at)
    VALUES(?,?,'open',?,?,?,?)`, refCode, location, priority, str(input.note ?? '', 'Nota', 240, true), time, time).lastInsertRowid;
  for (const [product, quantity] of lines) {
    run(db, 'INSERT INTO pick_lines(pick_order_id,product,quantity) VALUES(?,?,?)', id, product, quantity);
  }
  return id;
}

function updatePickProgress(db, input, time) {
  const pickId = integer(input.id, 'Pedido');
  const order = one(db, 'SELECT * FROM pick_orders WHERE id=?', pickId);
  if (!order || order.status === 'dispatched' || order.status === 'cancelled') {
    throw new InputError('El pedido ya fue despachado o cancelado.', 409);
  }
  if (input.line) {
    const line = one(db, 'SELECT * FROM pick_lines WHERE id=? AND pick_order_id=?', integer(input.line, 'Renglón'), pickId);
    if (!line) throw new InputError('Renglón de surtido no encontrado.', 404);
    const picked = decimal(input.picked, 'Cantidad preparada', 3, true);
    if (picked > line.quantity) throw new InputError('La cantidad preparada no puede superar lo solicitado.', 409);
    const lotId = input.lot_id ? integer(input.lot_id, 'Lote') : line.lot_id;
    run(db, 'UPDATE pick_lines SET picked=?, lot_id=? WHERE id=?', picked, lotId, line.id);
  }
  const lines = all(db, 'SELECT quantity, picked FROM pick_lines WHERE pick_order_id=?', pickId);
  const allPicked = lines.every(l => l.picked === l.quantity);
  const anyPicked = lines.some(l => l.picked > 0);
  const nextStatus = allPicked ? 'packed' : anyPicked ? 'picking' : 'open';
  run(db, 'UPDATE pick_orders SET status=?, updated_at=? WHERE id=?', nextStatus, time, pickId);
  return pickId;
}

function dispatchPickOrder(db, operation, input, time) {
  const pickId = integer(input.id, 'Pedido');
  const order = one(db, 'SELECT * FROM pick_orders WHERE id=?', pickId);
  if (!order || order.status === 'dispatched' || order.status === 'cancelled') {
    throw new InputError('El pedido no está disponible para despacho.', 409);
  }
  const lines = all(db, 'SELECT * FROM pick_lines WHERE pick_order_id=? ORDER BY id', pickId);
  if (!lines.length) throw new InputError('El pedido no tiene renglones.', 409);
  for (const line of lines) {
    const qtyToShip = line.picked > 0 ? line.picked : line.quantity;
    const product = one(db, 'SELECT * FROM products WHERE id=?', line.product);
    const ledgerId = post(db, operation, line.product, order.location, -qtyToShip);
    applyTraceabilityOutbound(db, {
      ledgerId, operationId: operation, product, locationId: order.location,
      quantity: qtyToShip, kind: 'out',
      input: { lot_id: line.lot_id, note: `Despacho ${order.reference}` }, time
    });
    if (line.picked === 0) {
      run(db, 'UPDATE pick_lines SET picked=? WHERE id=?', qtyToShip, line.id);
    }
  }
  run(db, "UPDATE pick_orders SET status='dispatched', updated_at=?, dispatch_operation=? WHERE id=?", time, operation, pickId);
  return pickId;
}

function saveApproval(db, actorId, input, time) {
  const product = reference(db, 'products', input.product, 'Producto');
  const supplier = input.supplier ? reference(db, 'suppliers', input.supplier) : null;
  const location = reference(db, 'locations', input.location);
  const quantity = decimal(input.quantity, 'Cantidad');
  const unitCost = decimal(input.unit_cost ?? '0', 'Costo unitario', 2, true);
  const currency = validCurrency(input.currency, 'MXN');
  const orderDate = str(input.order_date || day(), 'Fecha de orden', 10);
  const dueDate = str(input.due_date || day(offset(now(), 7)), 'Fecha esperada', 10);
  const reason = str(input.reason ?? '', 'Motivo', 240, true);
  const policy = str(input.policy ?? 'risk_first', 'Política', 32, true) || 'risk_first';
  let constraintsJson = '[]';
  if (input.constraints_json) {
    try { constraintsJson = JSON.stringify(JSON.parse(input.constraints_json)); }
    catch { constraintsJson = '[]'; }
  }
  return run(db, `INSERT INTO replenishment_approvals(product,supplier,location,quantity,unit_cost,currency,order_date,due_date,status,reason,constraints_json,policy,actor,created_at)
    VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?,?)`,
    product, supplier, location, quantity, unitCost, currency, orderDate, dueDate, reason, constraintsJson, policy, actorId, time).lastInsertRowid;
}

function decideApproval(db, input, time) {
  const id = integer(input.id, 'Propuesta');
  const row = one(db, 'SELECT * FROM replenishment_approvals WHERE id=?', id);
  if (!row || !['pending', 'approved'].includes(row.status)) {
    throw new InputError('La propuesta ya fue procesada.', 409);
  }
  const decision = str(input.decision, 'Decisión', 16);
  if (!['approve', 'reject', 'order'].includes(decision)) throw new InputError('Decisión inválida.');
  if (decision === 'reject') {
    run(db, "UPDATE replenishment_approvals SET status='rejected', decided_at=? WHERE id=?", time, id);
    return id;
  }
  if (decision === 'approve') {
    run(db, "UPDATE replenishment_approvals SET status='approved', decided_at=? WHERE id=?", time, id);
    return id;
  }
  // Explicit user authorization to generate a PO from the approved recommendation.
  if (!row.supplier) throw new InputError('Asigna un proveedor antes de generar la orden de compra.', 422);
  const due = row.due_date >= day() ? row.due_date : day(offset(now(), 7));
  const orderId = run(db, 'INSERT INTO orders(supplier,location,created,due,note,currency) VALUES(?,?,?,?,?,?)',
    row.supplier, row.location, time, due,
    str(input.note || `Reposición aprobada #${row.id}: ${row.reason}`, 'Referencia', 240, true),
    row.currency || 'MXN').lastInsertRowid;
  run(db, 'INSERT INTO order_lines(order_id,product,quantity,unit_cost) VALUES(?,?,?,?)',
    orderId, row.product, row.quantity, row.unit_cost);
  run(db, "UPDATE replenishment_approvals SET status='ordered', order_id=?, decided_at=? WHERE id=?", orderId, time, id);
  return orderId;
}

function saveIntegrationProfile(db, input, time) {
  const name = str(input.name, 'Nombre de perfil', 100);
  const connectorType = str(input.connector_type, 'Conector', 24);
  if (!['csv', 'excel_xml', 'rest_api', 'odoo', 'erpnext', 'pos_sales'].includes(connectorType)) {
    throw new InputError('Tipo de conector inválido.');
  }
  const direction = str(input.direction ?? 'bidirectional', 'Dirección', 20);
  if (!['import', 'export', 'bidirectional'].includes(direction)) throw new InputError('Dirección inválida.');
  let mappingJson = '{}';
  let configJson = '{}';
  if (input.mapping_json) {
    try { mappingJson = JSON.stringify(JSON.parse(input.mapping_json)); }
    catch { throw new InputError('El mapeo JSON no es válido.'); }
  }
  if (input.config_json) {
    try { configJson = JSON.stringify(JSON.parse(input.config_json)); }
    catch { throw new InputError('La configuración JSON no es válida.'); }
  }
  const active = String(input.active ?? '1') === '0' ? 0 : 1;
  if (input.id) {
    const id = integer(input.id, 'Perfil');
    if (!one(db, 'SELECT 1 FROM integration_profiles WHERE id=?', id)) throw new InputError('El perfil no existe.', 404);
    run(db, `UPDATE integration_profiles SET name=?, connector_type=?, direction=?, mapping_json=?, config_json=?, active=?, updated_at=? WHERE id=?`,
      name, connectorType, direction, mappingJson, configJson, active, time, id);
    return id;
  }
  return run(db, `INSERT INTO integration_profiles(name,connector_type,direction,mapping_json,config_json,active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`, name, connectorType, direction, mappingJson, configJson, active, time, time).lastInsertRowid;
}

export function mutate(db, actor, action, input, time = now()) {
  const role = actor.role;
  const administrator = ['master', 'product', 'import', 'user', 'user-status', 'user-password', 'supplier-product', 'cycle-policy', 'integration-profile'];
  const operator = ['move', 'batch-count', 'order', 'receive', 'close', 'pick-create', 'pick-update', 'pick-dispatch', 'pick-cancel', 'approval-create', 'approval-decide'];
  if (!(administrator.includes(action) && role === 'admin') &&
      !(operator.includes(action) && ['admin', 'operator'].includes(role))) {
    throw new InputError('Tu rol no permite esta operación.', 403);
  }
  const request = str(input.request, 'Identificador de operación', 64);
  const fingerprint = action === 'user' || action === 'user-password'
    ? digest(JSON.stringify([action, input.name ?? '', input.role ?? '', input.id ?? '']))
    : digest(JSON.stringify([action, action === 'import' ? input.csv : input]));
  return transaction(db, () => {
    if (!one(db, 'SELECT 1 FROM users WHERE id=? AND role=? AND active=1', actor.id, role)) {
      throw new InputError('La cuenta ya no tiene permiso para esta operación.', 403);
    }
    const existing = one(db, 'SELECT actor,fingerprint,entity FROM operations WHERE request=?', request);
    if (existing) {
      if (existing.actor !== actor.id || existing.fingerprint !== fingerprint) throw new InputError('El identificador ya pertenece a otra operación.', 409);
      return { id: existing.entity, repeated: true };
    }
    const requiresNote = ['move', 'batch-count', 'receive', 'close'].includes(action);
    const note = str(input.note, 'Motivo o referencia', 240, !requiresNote);
    const operation = one(db, 'SELECT COALESCE(MAX(id),0)+1 AS id FROM operations').id;
    const recordedAction = action === 'move' ? str(input.kind, 'Tipo', 20)
      : action === 'batch-count' ? 'count'
      : action === 'pick-dispatch' ? 'out'
      : action;
    let entity = null;
    switch (action) {
      case 'master': entity = saveMaster(db, input); break;
      case 'product': entity = saveProduct(db, input, time); break;
      case 'supplier-product': entity = saveSupplierProduct(db, input); break;
      case 'cycle-policy': entity = saveCyclePolicy(db, input); break;
      case 'integration-profile': entity = saveIntegrationProfile(db, input, time); break;
      case 'import': {
        if (input.errors?.length) throw new InputError('El catálogo cambió. Vuelve a validar el CSV antes de importarlo.', 409);
        if (!input.rows.length) throw new InputError('El CSV debe incluir al menos un producto.');
        for (const [index, row] of input.rows.entries()) {
          try { saveProduct(db, row, time); }
          catch (error) {
            if (error instanceof InputError || (error.errcode & 255) === 19) {
              throw new InputError(`Registro ${index + 1}: ${error instanceof InputError ? error.message : 'SKU o código duplicado.'}`);
            }
            throw error;
          }
        }
        break;
      }
      case 'order': entity = purchase(db, input); break;
      case 'close': {
        entity = reference(db, 'orders', input.id, 'Orden');
        if (!run(db, 'UPDATE orders SET closed=1, status_note=? WHERE id=? AND closed=0', note, entity).changes) {
          throw new InputError('La orden ya está cerrada.', 409);
        }
        break;
      }
      case 'pick-create': entity = createPickOrder(db, input, time); break;
      case 'pick-update': entity = updatePickProgress(db, input, time); break;
      case 'pick-cancel': {
        entity = integer(input.id, 'Pedido');
        if (!run(db, "UPDATE pick_orders SET status='cancelled', updated_at=? WHERE id=? AND status IN ('open','picking','packed')", time, entity).changes) {
          throw new InputError('El pedido no puede cancelarse.', 409);
        }
        break;
      }
      case 'approval-create': entity = saveApproval(db, actor.id, input, time); break;
      case 'approval-decide': entity = decideApproval(db, input, time); break;
      case 'user': {
        const userRole = str(input.role, 'Rol');
        if (!['admin', 'operator', 'reader'].includes(userRole)) throw new InputError('Rol inválido.');
        entity = run(db, 'INSERT INTO users(name,password,role) VALUES(?,?,?)', str(input.name, 'Usuario', 64), credentials(input.password), userRole).lastInsertRowid;
        break;
      }
      case 'user-status':
      case 'user-password': {
        entity = reference(db, 'users', input.id, 'Usuario');
        if (action === 'user-status') {
          if (entity === actor.id) throw new InputError('Tu propia cuenta debe permanecer activa.');
          run(db, 'UPDATE users SET active=? WHERE id=?', integer(input.active, 'Estado', 0, 1), entity);
        } else run(db, 'UPDATE users SET password=? WHERE id=?', credentials(input.password), entity);
        run(db, 'DELETE FROM sessions WHERE user=?', entity);
        break;
      }
      case 'move': entity = integer(input.product, 'Producto'); break;
      case 'batch-count': entity = integer(input.location, 'Ubicación'); break;
      case 'pick-dispatch': entity = integer(input.id, 'Pedido'); break;
      case 'receive':
        entity = integer(input.line, 'Renglón');
        if (one(db, "SELECT 1 FROM operations WHERE action='receive' AND entity=? AND note=? COLLATE NOCASE", entity, note)) {
          throw new InputError('Ya se registró esa referencia de entrega en este renglón.', 409);
        }
        break;
    }
    run(db, 'INSERT INTO operations(id,request,actor,action,at,note,entity,fingerprint) VALUES(?,?,?,?,?,?,?,?)',
      operation, request, actor.id, recordedAction, time, note, entity, fingerprint);
    if (action === 'move') move(db, operation, input, time);
    if (action === 'batch-count') batchCount(db, operation, input);
    if (action === 'receive') receipt(db, operation, input, time);
    if (action === 'pick-dispatch') dispatchPickOrder(db, operation, input, time);
    return { id: entity, repeated: false };
  });
}
