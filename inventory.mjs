import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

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

export function open(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32000');
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) {
      db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
      db.exec('PRAGMA user_version=1');
    } else if (version === 1) {
      ensureStockCurrent(db);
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

function reference(db, table, value, label = named[table]) {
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
  run(db, 'INSERT INTO ledger(operation,product,location,delta,balance,prior,counted,order_line) VALUES(?,?,?,?,?,?,?,?)',
    operation, product, location, change, next, count === null ? null : current, count, line);
}

function saveProduct(db, input, time) {
  const barcode = str(input.barcode, 'Código de barras', 64, true) || null;
  const values = [
    str(String(input.sku ?? '').trim().normalize('NFC').toUpperCase(), 'SKU', 64), str(input.name, 'Nombre'),
    reference(db, 'categories', input.category), reference(db, 'units', input.unit),
    input.supplier ? reference(db, 'suppliers', input.supplier) : null, barcode,
    decimal(input.cost, 'Costo unitario', 2, true), decimal(input.minimum, 'Mínimo', 3, true)
  ];
  if (!input.id) return run(db, 'INSERT INTO products(sku,name,category,unit,supplier,barcode,cost,minimum,created) VALUES(?,?,?,?,?,?,?,?,?)',
    ...values, time).lastInsertRowid;
  const id = reference(db, 'products', input.id, 'Producto');
  const previous = one(db, 'SELECT unit FROM products WHERE id=?', id);
  if (previous.unit !== values[3] && (one(db, 'SELECT 1 FROM ledger WHERE product=? LIMIT 1', id)
      || one(db, 'SELECT 1 FROM order_lines WHERE product=? LIMIT 1', id))) {
    throw new InputError('La unidad queda fija cuando el producto ya tiene operaciones.');
  }
  run(db, 'UPDATE products SET sku=?, name=?, category=?, unit=?, supplier=?, barcode=?, cost=?, minimum=? WHERE id=?', ...values, id);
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
    if (!id) return run(db, 'INSERT INTO locations(name,warehouse) VALUES(?,?)', name, warehouse).lastInsertRowid;
  }
  if (kind === 'suppliers') {
    const lead = integer(input.lead, 'Plazo en días', 1, 365);
    if (!id) return run(db, 'INSERT INTO suppliers(name,lead) VALUES(?,?)', name, lead).lastInsertRowid;
    run(db, 'UPDATE suppliers SET name=?,lead=? WHERE id=?', name, lead, id);
    return id;
  }
  if (!id) return run(db, `INSERT INTO ${kind}(name) VALUES(?)`, name).lastInsertRowid;
  run(db, `UPDATE ${kind} SET name=? WHERE id=?`, name, id);
  return id;
}

function move(db, operation, input) {
  const product = reference(db, 'products', input.product, 'Producto');
  const location = reference(db, 'locations', input.location);
  const kind = input.kind;
  if (kind === 'count') {
    const expected = integer(input.version, 'Versión del saldo', 0, Number.MAX_SAFE_INTEGER);
    const current = balance(db, product, location);
    if (current.version !== expected) throw new InputError('El saldo cambió después de abrir el conteo. Consulta el nuevo saldo y vuelve a contar.', 409);
    const count = decimal(input.quantity, 'Conteo físico', 3, true);
    post(db, operation, product, location, count - current.balance, count);
    return product;
  }
  const quantity = decimal(input.quantity, 'Cantidad');
  if (['in','return_in','adjust_in'].includes(kind)) post(db, operation, product, location, quantity);
  else if (['out','return_out','adjust_out'].includes(kind)) post(db, operation, product, location, -quantity);
  else if (kind === 'transfer') {
    const destination = reference(db, 'locations', input.destination, 'Destino');
    if (destination === location) throw new InputError('Selecciona ubicaciones distintas.');
    post(db, operation, product, location, -quantity);
    post(db, operation, product, destination, quantity);
  } else throw new InputError('Tipo de movimiento inválido.');
  return product;
}

function purchase(db, input) {
  const supplier = reference(db, 'suppliers', input.supplier);
  const location = reference(db, 'locations', input.location);
  const due = str(input.due, 'Fecha esperada', 10, true)
    || day(offset(now(), one(db, 'SELECT lead FROM suppliers WHERE id=?', supplier).lead));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(Date.parse(due)) || day(new Date(due)) !== due || due < day()) {
    throw new InputError('La fecha esperada debe ser válida y no anterior a hoy (UTC).');
  }
  const items = (input.lines ?? []).filter(line => line.product || line.quantity);
  if (items.length < 1 || items.length > 100) throw new InputError('Incluye entre 1 y 100 renglones.');
  const lines = items.map(line => [reference(db, 'products', line.product, 'Producto'), decimal(line.quantity, 'Cantidad solicitada')]);
  if (new Set(lines.map(line => line[0])).size !== lines.length) throw new InputError('Agrupa las cantidades del mismo producto en un renglón.');
  const id = run(db, 'INSERT INTO orders(supplier,location,created,due,note) VALUES(?,?,?,?,?)',
    supplier, location, now(), due, str(input.note, 'Referencia', 240, true)).lastInsertRowid;
  for (const [product, quantity] of lines) run(db, 'INSERT INTO order_lines(order_id,product,quantity) VALUES(?,?,?)', id, product, quantity);
  return id;
}

function receipt(db, operation, input) {
  const line = one(db, `SELECT l.*,o.closed,o.location FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE l.id=?`,
    integer(input.line, 'Renglón'));
  if (!line || line.closed) throw new InputError('El renglón no pertenece a una orden abierta.', 409);
  const quantity = decimal(input.quantity, 'Cantidad recibida');
  if (quantity > line.quantity - line.received) throw new InputError('La recepción supera la cantidad pendiente.', 409);
  post(db, operation, line.product, line.location, quantity, null, line.id);
  run(db, 'UPDATE order_lines SET received=received+? WHERE id=?', quantity, line.id);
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

export function mutate(db, actor, action, input, time = now()) {
  const role = actor.role;
  const administrator = ['master','product','import','user','user-status','user-password'];
  const operator = ['move','batch-count','order','receive','close'];
  if (!(administrator.includes(action) && role === 'admin') &&
      !(operator.includes(action) && ['admin','operator'].includes(role))) {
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
    const note = str(input.note, 'Motivo o referencia', 240, action !== 'move' && action !== 'batch-count' && action !== 'receive' && action !== 'close');
    // Reserve the operation identifier before inserting dependent ledger rows.
    const operation = one(db, 'SELECT COALESCE(MAX(id),0)+1 AS id FROM operations').id;
    const recordedAction = action === 'move' ? str(input.kind, 'Tipo', 20) : action === 'batch-count' ? 'count' : action;
    let entity = null;
    switch (action) {
      case 'master': entity = saveMaster(db, input); break;
      case 'product': entity = saveProduct(db, input, time); break;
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
        if (!run(db, 'UPDATE orders SET closed=1 WHERE id=? AND closed=0', entity).changes) throw new InputError('La orden ya está cerrada.', 409);
        break;
      }
      case 'user': {
        const role = str(input.role, 'Rol');
        if (!['admin','operator','reader'].includes(role)) throw new InputError('Rol inválido.');
        entity = run(db, 'INSERT INTO users(name,password,role) VALUES(?,?,?)', str(input.name, 'Usuario', 64), credentials(input.password), role).lastInsertRowid;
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
      case 'receive':
        entity = integer(input.line, 'Renglón');
        if (one(db, "SELECT 1 FROM operations WHERE action='receive' AND entity=? AND note=? COLLATE NOCASE", entity, note)) {
          throw new InputError('Ya se registró esa referencia de entrega en este renglón.', 409);
        }
        break;
    }
    run(db, 'INSERT INTO operations(id,request,actor,action,at,note,entity,fingerprint) VALUES(?,?,?,?,?,?,?,?)',
      operation, request, actor.id, recordedAction, time, note, entity, fingerprint);
    if (action === 'move') move(db, operation, input);
    if (action === 'batch-count') batchCount(db, operation, input);
    if (action === 'receive') receipt(db, operation, input);
    return { id: entity, repeated: false };
  });
}
