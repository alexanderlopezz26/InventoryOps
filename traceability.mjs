import { all, day, offset, one, run, str, InputError } from './inventory.mjs';

export function validIsoDate(value, label, optional = true) {
  const clean = str(value, label, 10, optional);
  if (!clean) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || !Number.isFinite(Date.parse(clean)) || day(new Date(clean)) !== clean) {
    throw new InputError(`${label} debe tener formato AAAA-MM-DD válido.`);
  }
  return clean;
}

export function parseSerialList(raw) {
  if (Array.isArray(raw)) return raw.map(v => String(v ?? '').trim()).filter(Boolean);
  return String(raw ?? '').split(/[\s,;]+/).map(v => v.trim()).filter(Boolean);
}

export function ensureLot(db, productId, lotCodeRaw, { mfgDate = null, expiryDate = null, note = '' } = {}, time) {
  const lotCode = str(lotCodeRaw, 'Código de lote', 64).normalize('NFC').toUpperCase();
  const mfg = validIsoDate(mfgDate, 'Fecha de fabricación', true);
  const exp = validIsoDate(expiryDate, 'Fecha de vencimiento', true);
  if (mfg && exp && exp < mfg) {
    throw new InputError('La fecha de vencimiento no puede ser anterior a la fecha de fabricación.');
  }
  const existing = one(db, 'SELECT * FROM lots WHERE product=? AND lot_code=?', productId, lotCode);
  if (existing) {
    if (exp && existing.expiry_date && existing.expiry_date !== exp) {
      throw new InputError(`El lote ${lotCode} ya tiene registrada fecha de vencimiento ${existing.expiry_date}.`, 409);
    }
    if (mfg && existing.mfg_date && existing.mfg_date !== mfg) {
      throw new InputError(`El lote ${lotCode} ya tiene registrada fecha de fabricación ${existing.mfg_date}.`, 409);
    }
    if ((exp && !existing.expiry_date) || (mfg && !existing.mfg_date)) {
      run(db, 'UPDATE lots SET mfg_date=COALESCE(mfg_date,?), expiry_date=COALESCE(expiry_date,?) WHERE id=?',
        mfg, exp, existing.id);
    }
    return existing.id;
  }
  return run(db, 'INSERT INTO lots(product,lot_code,mfg_date,expiry_date,created_at,note) VALUES(?,?,?,?,?,?)',
    productId, lotCode, mfg, exp, time, str(note, 'Nota de lote', 240, true)).lastInsertRowid;
}

export function lotBalance(db, productId, locationId, lotId) {
  return one(db, 'SELECT balance,version FROM lot_stock_current WHERE product=? AND location=? AND lot_id=?',
    productId, locationId, lotId) ?? { balance: 0, version: 0 };
}

export function postLotLedger(db, ledgerId, operationId, productId, locationId, lotId, delta) {
  const current = lotBalance(db, productId, locationId, lotId).balance;
  const next = current + delta;
  if (next < 0) {
    const lot = one(db, 'SELECT lot_code FROM lots WHERE id=?', lotId);
    throw new InputError(`Existencias insuficientes en lote ${lot?.lot_code ?? lotId}. Disponible: ${current / 1000}.`, 409);
  }
  if (next > 1000000000000) throw new InputError('El saldo del lote supera el máximo admitido.');
  run(db, `INSERT INTO lot_ledger(ledger_id,operation,product,location,lot_id,delta,balance)
    VALUES(?,?,?,?,?,?,?)`, ledgerId, operationId, productId, locationId, lotId, delta, next);
}

export function availableLots(db, productId, locationId, policy = 'FIFO', { includeExpired = false, today = day() } = {}) {
  const orderSql = policy === 'FEFO'
    ? 'CASE WHEN l.expiry_date IS NULL THEN 1 ELSE 0 END, l.expiry_date ASC, CASE WHEN l.mfg_date IS NULL THEN 1 ELSE 0 END, l.mfg_date ASC, l.id ASC'
    : 'CASE WHEN l.mfg_date IS NULL THEN 1 ELSE 0 END, l.mfg_date ASC, l.created_at ASC, l.id ASC';
  const rows = all(db, `SELECT s.lot_id, s.balance, l.lot_code, l.mfg_date, l.expiry_date, l.created_at
    FROM lot_stock_current s JOIN lots l ON l.id=s.lot_id
    WHERE s.product=? AND s.location=? AND s.balance>0
    ORDER BY ${orderSql}`, productId, locationId);
  return includeExpired ? rows : rows.filter(r => !r.expiry_date || r.expiry_date >= today);
}

export function allocateLots(db, productId, locationId, qtyNeeded, policy = 'FIFO', options = {}) {
  const lots = availableLots(db, productId, locationId, policy, options);
  const allocations = [];
  let remaining = qtyNeeded;
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.balance);
    allocations.push({ lotId: lot.lot_id, lotCode: lot.lot_code, expiryDate: lot.expiry_date, quantity: take });
    remaining -= take;
  }
  if (remaining > 0) {
    throw new InputError(`Lotes vigentes insuficientes (${policy}) para cubrir la salida. Faltan ${remaining / 1000}.`, 409);
  }
  return allocations;
}

export function applyTraceabilityInbound(db, { ledgerId, operationId, product, locationId, quantity, input, time }) {
  const lotCode = str(input.lot_code ?? input.lotCode ?? '', 'Código de lote', 64, true);
  const serials = parseSerialList(input.serial_codes ?? input.serialCodes ?? '');
  const mfgDate = validIsoDate(input.mfg_date ?? input.mfgDate ?? '', 'Fecha de fabricación', true);
  let expiryDate = validIsoDate(input.expiry_date ?? input.expiryDate ?? '', 'Fecha de vencimiento', true);
  if (!expiryDate && mfgDate && product.shelf_life_days) {
    expiryDate = day(offset(mfgDate + 'T00:00:00Z', product.shelf_life_days));
  }

  let lotId = null;
  if (lotCode) {
    lotId = ensureLot(db, product.id, lotCode, { mfgDate, expiryDate, note: input.note ?? '' }, time);
    postLotLedger(db, ledgerId, operationId, product.id, locationId, lotId, quantity);
  } else if (product.tracking_mode === 'lot') {
    throw new InputError(`El producto ${product.sku} requiere código de lote en entradas y recepciones.`);
  }

  if (product.tracking_mode === 'serial' || serials.length > 0) {
    if (quantity % 1000 !== 0) {
      throw new InputError('Los productos serializados requieren cantidades enteras.');
    }
    const expectedUnits = quantity / 1000;
    if (serials.length !== expectedUnits) {
      throw new InputError(`Captura exactamente ${expectedUnits} número(s) de serie para ${product.sku}.`);
    }
    if (new Set(serials.map(s => s.toUpperCase())).size !== serials.length) {
      throw new InputError('La lista contiene números de serie repetidos.');
    }
    for (const rawCode of serials) {
      const code = str(rawCode, 'Número de serie', 64).normalize('NFC').toUpperCase();
      const existing = one(db, 'SELECT * FROM serials WHERE product=? AND serial_code=?', product.id, code);
      let serialId;
      if (existing) {
        if (existing.status === 'in_stock') {
          throw new InputError(`El número de serie ${code} ya está en existencias.`, 409);
        }
        run(db, `UPDATE serials SET status='in_stock', location=?, lot_id=COALESCE(?,lot_id),
          mfg_date=COALESCE(?,mfg_date), expiry_date=COALESCE(?,expiry_date), last_operation=? WHERE id=?`,
          locationId, lotId, mfgDate, expiryDate, operationId, existing.id);
        serialId = existing.id;
      } else {
        serialId = run(db, `INSERT INTO serials(product,serial_code,lot_id,location,status,mfg_date,expiry_date,last_operation)
          VALUES(?,?,?,?,'in_stock',?,?,?)`,
          product.id, code, lotId, locationId, mfgDate, expiryDate, operationId).lastInsertRowid;
      }
      run(db, `INSERT INTO serial_events(serial_id,operation,ledger_id,from_location,to_location,status,at,note)
        VALUES(?,?,?,?,?,'in_stock',?,?)`,
        serialId, operationId, ledgerId, null, locationId, time, str(input.note ?? '', 'Nota', 240, true));
    }
  }
  return { lotId, serialCount: serials.length };
}

export function applyTraceabilityOutbound(db, {
  ledgerId, destLedgerId = null, operationId, product, locationId, destinationId = null,
  quantity, kind, input, time
}) {
  const lotCode = str(input.lot_code ?? input.lotCode ?? '', 'Código de lote', 64, true);
  const explicitLotId = input.lot_id ? Number(input.lot_id) : null;
  const serials = parseSerialList(input.serial_codes ?? input.serialCodes ?? '');
  const allowExpired = kind === 'adjust_out' || kind === 'return_out' || input.allow_expired === '1';
  const today = time.slice(0, 10);

  let allocations = [];
  if (explicitLotId || lotCode) {
    const lot = explicitLotId
      ? one(db, 'SELECT * FROM lots WHERE id=? AND product=?', explicitLotId, product.id)
      : one(db, 'SELECT * FROM lots WHERE product=? AND lot_code=?', product.id, lotCode.normalize('NFC').toUpperCase());
    if (!lot) throw new InputError('El lote especificado no existe para este producto.', 404);
    if (!allowExpired && lot.expiry_date && lot.expiry_date < today) {
      throw new InputError(`El lote ${lot.lot_code} venció el ${lot.expiry_date}. Usa un ajuste de baja o selecciona un lote vigente.`, 409);
    }
    allocations = [{ lotId: lot.id, lotCode: lot.lot_code, expiryDate: lot.expiry_date, quantity }];
  } else {
    const hasTrackedLots = one(db, 'SELECT 1 FROM lot_stock_current WHERE product=? AND location=? AND balance>0 LIMIT 1', product.id, locationId);
    if (product.tracking_mode === 'lot' || hasTrackedLots) {
      allocations = allocateLots(db, product.id, locationId, quantity, product.allocation_policy || 'FIFO', {
        includeExpired: allowExpired, today
      });
    }
  }

  for (const alloc of allocations) {
    postLotLedger(db, ledgerId, operationId, product.id, locationId, alloc.lotId, -alloc.quantity);
    if (destinationId && destLedgerId) {
      postLotLedger(db, destLedgerId, operationId, product.id, destinationId, alloc.lotId, alloc.quantity);
    }
  }

  if (product.tracking_mode === 'serial' || serials.length > 0) {
    if (quantity % 1000 !== 0) throw new InputError('Los productos serializados requieren cantidades enteras.');
    const expectedUnits = quantity / 1000;
    let selectedSerials = [];
    if (serials.length > 0) {
      if (serials.length !== expectedUnits) {
        throw new InputError(`Indica exactamente ${expectedUnits} número(s) de serie para ${product.sku}.`);
      }
      if (new Set(serials.map(s => s.toUpperCase())).size !== serials.length) {
        throw new InputError('La lista contiene números de serie repetidos.');
      }
      for (const rawCode of serials) {
        const code = str(rawCode, 'Número de serie', 64).normalize('NFC').toUpperCase();
        const row = one(db, "SELECT * FROM serials WHERE product=? AND serial_code=? AND location=? AND status='in_stock'",
          product.id, code, locationId);
        if (!row) throw new InputError(`Número de serie ${code} no disponible en esta ubicación.`, 409);
        selectedSerials.push(row);
      }
    } else {
      // Automatic FIFO/FEFO serial selection when user doesn't pick explicit serials
      const orderSql = (product.allocation_policy || 'FIFO') === 'FEFO'
        ? 'CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, id ASC'
        : 'CASE WHEN mfg_date IS NULL THEN 1 ELSE 0 END, mfg_date ASC, id ASC';
      selectedSerials = all(db, `SELECT * FROM serials WHERE product=? AND location=? AND status='in_stock'
        ORDER BY ${orderSql} LIMIT ?`, product.id, locationId, expectedUnits);
      if (selectedSerials.length < expectedUnits) {
        throw new InputError(`Series disponibles insuficientes (${selectedSerials.length} de ${expectedUnits}).`, 409);
      }
    }
    const nextStatus = destinationId ? 'in_stock' : kind === 'return_out' ? 'returned' : kind === 'adjust_out' ? 'adjusted_out' : 'shipped';
    const nextLoc = destinationId ?? null;
    for (const s of selectedSerials) {
      run(db, 'UPDATE serials SET status=?, location=?, last_operation=? WHERE id=?', nextStatus, nextLoc, operationId, s.id);
      run(db, `INSERT INTO serial_events(serial_id,operation,ledger_id,from_location,to_location,status,at,note)
        VALUES(?,?,?,?,?,?,?,?)`,
        s.id, operationId, destinationId && destLedgerId ? destLedgerId : ledgerId,
        locationId, nextLoc, nextStatus, time, str(input.note ?? '', 'Nota', 240, true));
    }
  }
  return allocations;
}

export function expiringLotsReport(db, { daysAhead = 30, location = 0, date = new Date() } = {}) {
  const today = day(date);
  const cutoff = day(offset(date, daysAhead));
  const rows = all(db, `SELECT s.product, s.location, s.lot_id, s.balance,
      l.lot_code, l.mfg_date, l.expiry_date,
      p.sku, p.name AS product_name, p.cost, p.allocation_policy, u.name AS unit,
      w.name || ' / ' || loc.name AS place
    FROM lot_stock_current s
    JOIN lots l ON l.id=s.lot_id
    JOIN products p ON p.id=s.product
    JOIN units u ON u.id=p.unit
    JOIN locations loc ON loc.id=s.location
    JOIN warehouses w ON w.id=loc.warehouse
    WHERE s.balance>0 AND l.expiry_date IS NOT NULL AND l.expiry_date<=? AND (?=0 OR s.location=?)
    ORDER BY l.expiry_date ASC, p.sku ASC`, cutoff, location, location);
  const todayMs = Date.parse(today + 'T00:00:00Z');
  return rows.map(r => {
    const daysLeft = Math.round((Date.parse(r.expiry_date + 'T00:00:00Z') - todayMs) / 86400000);
    return {
      ...r,
      daysLeft,
      expired: daysLeft < 0,
      valueCents: Math.ceil((r.balance * r.cost) / 1000)
    };
  });
}

export function lotStockRows(db, { product = 0, location = 0, search = '' } = {}) {
  const clean = String(search ?? '').trim().toLocaleLowerCase('es');
  const rows = all(db, `SELECT s.product, s.location, s.lot_id, s.balance,
      l.lot_code, l.mfg_date, l.expiry_date,
      p.sku, p.name AS product_name, p.tracking_mode, p.allocation_policy, u.name AS unit,
      w.name || ' / ' || loc.name AS place
    FROM lot_stock_current s
    JOIN lots l ON l.id=s.lot_id
    JOIN products p ON p.id=s.product
    JOIN units u ON u.id=p.unit
    JOIN locations loc ON loc.id=s.location
    JOIN warehouses w ON w.id=loc.warehouse
    WHERE s.balance>0 AND (?=0 OR s.product=?) AND (?=0 OR s.location=?)
    ORDER BY p.sku, CASE WHEN l.expiry_date IS NULL THEN 1 ELSE 0 END, l.expiry_date ASC, l.id ASC`,
    product, product, location, location);
  if (!clean) return rows;
  return rows.filter(r => [r.sku, r.product_name, r.lot_code, r.place].some(v => v?.toLocaleLowerCase('es').includes(clean)));
}

export function serialRows(db, { product = 0, location = 0, status = '', search = '' } = {}) {
  const clean = String(search ?? '').trim().toLocaleLowerCase('es');
  const rows = all(db, `SELECT sr.*, p.sku, p.name AS product_name, l.lot_code,
      CASE WHEN sr.location IS NOT NULL THEN w.name || ' / ' || loc.name ELSE '—' END AS place
    FROM serials sr
    JOIN products p ON p.id=sr.product
    LEFT JOIN lots l ON l.id=sr.lot_id
    LEFT JOIN locations loc ON loc.id=sr.location
    LEFT JOIN warehouses w ON w.id=loc.warehouse
    WHERE (?=0 OR sr.product=?) AND (?=0 OR sr.location=?) AND (?='' OR sr.status=?)
    ORDER BY sr.id DESC LIMIT 200`,
    product, product, location, location, status, status);
  if (!clean) return rows;
  return rows.filter(r => [r.sku, r.product_name, r.serial_code, r.lot_code, r.place].some(v => v?.toLocaleLowerCase('es').includes(clean)));
}

export function productTraceability(db, productId, location = 0) {
  const lots = lotStockRows(db, { product: productId, location });
  const serials = serialRows(db, { product: productId, location });
  const lotHistory = all(db, `SELECT ll.id, ll.operation, ll.delta, ll.balance, o.at, o.action, o.note,
      u.name AS actor, l.lot_code, l.expiry_date, w.name || ' / ' || loc.name AS place
    FROM lot_ledger ll
    JOIN operations o ON o.id=ll.operation
    JOIN users u ON u.id=o.actor
    JOIN lots l ON l.id=ll.lot_id
    JOIN locations loc ON loc.id=ll.location
    JOIN warehouses w ON w.id=loc.warehouse
    WHERE ll.product=? AND (?=0 OR ll.location=?)
    ORDER BY ll.id DESC LIMIT 100`, productId, location, location);
  const serialHistory = all(db, `SELECT se.*, sr.serial_code, o.action, u.name AS actor,
      CASE WHEN se.from_location IS NOT NULL THEN fw.name || ' / ' || fl.name ELSE '—' END AS from_place,
      CASE WHEN se.to_location IS NOT NULL THEN tw.name || ' / ' || tl.name ELSE '—' END AS to_place
    FROM serial_events se
    JOIN serials sr ON sr.id=se.serial_id
    JOIN operations o ON o.id=se.operation
    JOIN users u ON u.id=o.actor
    LEFT JOIN locations fl ON fl.id=se.from_location
    LEFT JOIN warehouses fw ON fw.id=fl.warehouse
    LEFT JOIN locations tl ON tl.id=se.to_location
    LEFT JOIN warehouses tw ON tw.id=tl.warehouse
    WHERE sr.product=?
    ORDER BY se.id DESC LIMIT 100`, productId);
  return { lots, serials, lotHistory, serialHistory };
}
