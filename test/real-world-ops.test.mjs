import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { open, all, one, run, mutate, balance, key, offset, transaction } from '../inventory.mjs';
import { analyze, locationCountSheet, lookupProducts, paginate, supplierReplenishmentGroups } from '../reports.mjs';
import { server } from '../app.mjs';
import { validate } from '../backup.mjs';

function makeDb(t) {
  const db = open(':memory:');
  t.after(() => db.close());
  run(db, "INSERT INTO users(name,password,role) VALUES('Admin','unused','admin')");
  const actor = { id: 1, role: 'admin' };
  const apply = (action, input, at) => mutate(db, actor, action, { request: key(), ...input }, at).id;
  const cat = apply('master', { kind: 'categories', name: 'General' });
  const unit = apply('master', { kind: 'units', name: 'Pieza' });
  const supA = apply('master', { kind: 'suppliers', name: 'Proveedor Alfa', lead: '7' });
  const supB = apply('master', { kind: 'suppliers', name: 'Proveedor Beta', lead: '5' });
  const wh = apply('master', { kind: 'warehouses', name: 'Central' });
  const locA = apply('master', { kind: 'locations', name: 'A-01', warehouse: wh });
  const locB = apply('master', { kind: 'locations', name: 'B-01', warehouse: wh });
  return { db, actor, apply, cat, unit, supA, supB, locA, locB };
}

async function startServer(t, db) {
  const service = server(db);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => new Promise(resolve => service.close(resolve)));
  const origin = 'http://127.0.0.1:' + service.address().port;
  const setupRes = await fetch(origin + '/setup', {
    method: 'POST', redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'admin', password: 'Clave-Segura-De-Prueba-2026', demo: '1' })
  });
  assert.equal(setupRes.status, 303);
  const cookie = setupRes.headers.get('set-cookie').split(';')[0];
  const home = await (await fetch(origin + '/movimientos', { headers: { Cookie: cookie } })).text();
  const csrf = home.match(/name="csrf" value="([a-f0-9]+)"/)?.[1];
  assert.ok(csrf);
  const post = (path, params) => fetch(origin + path, {
    method: 'POST', redirect: 'manual',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, ...params })
  });
  return { origin, cookie, csrf, post };
}

test('lookupProducts resolves exact barcodes (with leading zeros), SKUs, partial names and escapes LIKE wildcards', t => {
  const { db, apply, cat, unit, supA, locA } = makeDb(t);
  const p1 = apply('product', { sku: 'TORN-001', name: 'Tornillo 100% acero', category: cat, unit, supplier: supA, barcode: '000750123456', cost: '1.50', minimum: '10' });
  const p2 = apply('product', { sku: 'TUER-002', name: 'Tuerca hexagonal', category: cat, unit, supplier: supA, barcode: '750999888777', cost: '0.80', minimum: '20' });
  apply('move', { kind: 'in', product: p1, location: locA, quantity: '25.5', note: 'Ingreso inicial' });

  const byBarcode = lookupProducts(db, '000750123456', locA);
  assert.equal(byBarcode.exact, true);
  assert.equal(byBarcode.data.length, 1);
  assert.equal(byBarcode.data[0].id, p1);
  assert.equal(byBarcode.data[0].balance, 25500);
  assert.ok(byBarcode.data[0].version > 0);

  const bySku = lookupProducts(db, 'torn-001', locA);
  assert.equal(bySku.exact, true);
  assert.equal(bySku.data[0].id, p1);

  const byWildcard = lookupProducts(db, '100%', locA);
  assert.equal(byWildcard.exact, false);
  assert.equal(byWildcard.data.length, 1);
  assert.equal(byWildcard.data[0].id, p1);

  const onlyPercent = lookupProducts(db, '%', locA);
  assert.equal(onlyPercent.data.length, 1);
  assert.equal(onlyPercent.data[0].id, p1);

  const byName = lookupProducts(db, 'Tuerca', 0);
  assert.equal(byName.exact, false);
  assert.equal(byName.data[0].id, p2);
});

test('batch-count reconciles multiple SKUs atomically and rolls back entirely on stale optimistic version', t => {
  const { db, actor, apply, cat, unit, supA, locA } = makeDb(t);
  const p1 = apply('product', { sku: 'CNT-01', name: 'Caja A', category: cat, unit, supplier: supA, cost: '10', minimum: '5' });
  const p2 = apply('product', { sku: 'CNT-02', name: 'Caja B', category: cat, unit, supplier: supA, cost: '20', minimum: '5' });
  const p3 = apply('product', { sku: 'CNT-03', name: 'Caja C', category: cat, unit, supplier: supA, cost: '30', minimum: '5' });
  apply('move', { kind: 'in', product: p1, location: locA, quantity: '10', note: 'Inicio' });
  apply('move', { kind: 'in', product: p2, location: locA, quantity: '15', note: 'Inicio' });

  const sheetNonZero = locationCountSheet(db, locA, '', true);
  assert.equal(sheetNonZero.length, 2);
  const sheetAll = locationCountSheet(db, locA, '', false);
  assert.equal(sheetAll.length, 3);

  const v1 = balance(db, p1, locA).version;
  const v2 = balance(db, p2, locA).version;

  // Concurrent movement changes p2 after opening the count sheet
  apply('move', { kind: 'out', product: p2, location: locA, quantity: '3', note: 'Salida concurrente' });

  assert.throws(() => mutate(db, actor, 'batch-count', {
    request: key(), location: locA, note: 'Conteo cíclico A-01',
    counts: [
      { product: p1, version: v1, quantity: '8' },
      { product: p2, version: v2, quantity: '12' },
      { product: p3, version: 0, quantity: '' }
    ]
  }), /CNT-02.*cambió/);

  // p1 must NOT have been modified because the batch rolled back atomically
  assert.equal(balance(db, p1, locA).balance, 10000);

  // Now reload versions and reconcile cleanly (omitting p3 with blank quantity)
  const freshV2 = balance(db, p2, locA).version;
  mutate(db, actor, 'batch-count', {
    request: key(), location: locA, note: 'Conteo cíclico A-01',
    counts: [
      { product: p1, version: v1, quantity: '8' },
      { product: p2, version: freshV2, quantity: '11.5' },
      { product: p3, version: 0, quantity: '' }
    ]
  });
  assert.equal(balance(db, p1, locA).balance, 8000);
  assert.equal(balance(db, p2, locA).balance, 11500);
  assert.equal(balance(db, p3, locA).balance, 0);
  validate(db);
});

test('supplierReplenishmentGroups consolidates suggested SKUs by preferred supplier and paginate slices cleanly', t => {
  const { db, apply, cat, unit, supA, supB, locA } = makeDb(t);
  const old = offset(new Date(), -60).toISOString();
  const p1 = apply('product', { sku: 'REP-1', name: 'Item 1', category: cat, unit, supplier: supA, cost: '10.00', minimum: '20' }, old);
  const p2 = apply('product', { sku: 'REP-2', name: 'Item 2', category: cat, unit, supplier: supA, cost: '5.00', minimum: '10' }, old);
  const p3 = apply('product', { sku: 'REP-3', name: 'Item 3', category: cat, unit, supplier: supB, cost: '12.00', minimum: '15' }, old);
  apply('move', { kind: 'in', product: p1, location: locA, quantity: '5', note: 'Inicio' }, old);
  apply('move', { kind: 'in', product: p2, location: locA, quantity: '2', note: 'Inicio' }, old);
  apply('move', { kind: 'in', product: p3, location: locA, quantity: '1', note: 'Inicio' }, old);

  const rows = analyze(db, locA);
  const groups = supplierReplenishmentGroups(rows);
  assert.equal(groups.length, 2);
  const alfa = groups.find(g => g.supplierId === supA);
  assert.equal(alfa.skuCount, 2);
  assert.ok(alfa.totalCostCents > 0n);

  const p = paginate(Array.from({ length: 125 }, (_, i) => i), '2', 50);
  assert.equal(p.page, 2);
  assert.equal(p.totalPages, 3);
  assert.equal(p.slice.length, 50);
  assert.equal(p.slice[0], 50);
});

test('HTTP concurrency: 20 simultaneous withdrawals never produce negative stock, and idempotency races post once', async t => {
  const db = open(':memory:');
  t.after(() => db.close());
  const { origin, cookie, post } = await startServer(t, db);

  // Set exact stock of 10 units for product 1 in location 1
  const current = balance(db, 1, 1);
  const countRes = await post('/move', {
    request: key(), kind: 'count', product: '1', location: '1',
    version: String(current.version), quantity: '10', note: 'Fijar saldo exacto para prueba'
  });
  assert.equal(countRes.status, 303);
  assert.equal(balance(db, 1, 1).balance, 10000);

  // 20 concurrent withdrawals of 1 unit each
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => post('/move', {
    request: key(), kind: 'out', product: '1', location: '1', quantity: '1', note: `Retiro concurrente ${i}`
  })));
  const succeeded = results.filter(r => r.status === 303).length;
  const rejected = results.filter(r => r.status === 409).length;
  assert.equal(succeeded, 10);
  assert.equal(rejected, 10);
  assert.equal(balance(db, 1, 1).balance, 0);

  // Idempotency race: 10 identical requests with same request key
  const sharedReq = key();
  const idemResults = await Promise.all(Array.from({ length: 10 }, () => post('/move', {
    request: sharedReq, kind: 'in', product: '1', location: '1', quantity: '5', note: 'Ingreso idempotente'
  })));
  assert.ok(idemResults.every(r => r.status === 303));
  assert.equal(balance(db, 1, 1).balance, 5000);

  // Lookup endpoint requires auth and returns exact match when authenticated
  const unauth = await fetch(origin + '/api/v1/lookup?q=EMP-001');
  assert.equal(unauth.status, 401);
  const authLookup = await fetch(origin + '/api/v1/lookup?q=EMP-001&location=1', { headers: { Cookie: cookie } });
  assert.equal(authLookup.status, 200);
  const lookupBody = await authLookup.json();
  assert.equal(lookupBody.exact, true);
  assert.equal(lookupBody.data[0].sku, 'EMP-001');
  assert.equal(lookupBody.data[0].balance, 5000);

  // Consolidated PO prefill from /analisis
  const poForm = await (await fetch(origin + '/compras?nueva=1&proveedor=1&reponer=1', { headers: { Cookie: cookie } })).text();
  assert.match(poForm, /Nueva orden de compra/);

  validate(db);
});

test('HTTP concurrency: simultaneous PO receipts never exceed ordered quantity and bidirectional transfers conserve total stock', async t => {
  const db = open(':memory:');
  t.after(() => db.close());
  const { post } = await startServer(t, db);

  // Create a PO for 10 units of product 1
  const poRes = await post('/order', {
    request: key(), supplier: '1', location: '1', note: 'OC concurrencia',
    item: '1', qty: '10'
  });
  assert.equal(poRes.status, 303);
  const orderId = Number(new URL(poRes.headers.get('location'), 'http://127.0.0.1').searchParams.get('orden'));
  const lineId = one(db, 'SELECT id FROM order_lines WHERE order_id=?', orderId).id;

  // 10 simultaneous receipts of 3 units each -> max 3 can succeed (9 <= 10)
  const recResults = await Promise.all(Array.from({ length: 10 }, (_, i) => post('/receive', {
    request: key(), order: String(orderId), line: String(lineId), quantity: '3', note: `Remisión-${i}`
  })));
  assert.equal(recResults.filter(r => r.status === 303).length, 3);
  assert.equal(recResults.filter(r => r.status === 409).length, 7);
  assert.equal(one(db, 'SELECT received FROM order_lines WHERE id=?', lineId).received, 9000);

  // Bidirectional concurrent transfers between location 1 and location 2
  const beforeTotal = balance(db, 1, 1).balance + balance(db, 1, 2).balance;
  await Promise.all([
    ...Array.from({ length: 6 }, (_, i) => post('/move', {
      request: key(), kind: 'transfer', product: '1', location: '1', destination: '2', quantity: '1', note: `T12-${i}`
    })),
    ...Array.from({ length: 6 }, (_, i) => post('/move', {
      request: key(), kind: 'transfer', product: '1', location: '2', destination: '1', quantity: '1', note: `T21-${i}`
    }))
  ]);
  const afterTotal = balance(db, 1, 1).balance + balance(db, 1, 2).balance;
  assert.equal(afterTotal, beforeTotal);
  assert.ok(balance(db, 1, 1).balance >= 0);
  assert.ok(balance(db, 1, 2).balance >= 0);
  validate(db);
});

test('multi-thread SQLite WAL contention: concurrent workers never lose updates or violate ledger invariants', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'inventoryops-wal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'concurrent.sqlite');
  const db = open(dbPath);
  run(db, "INSERT INTO users(name,password,role) VALUES('WorkerAdmin','unused','admin')");
  const actor = { id: 1, role: 'admin' };
  const apply = (a, i) => mutate(db, actor, a, { request: key(), ...i }).id;
  const cat = apply('master', { kind: 'categories', name: 'General' });
  const unit = apply('master', { kind: 'units', name: 'Pieza' });
  const wh = apply('master', { kind: 'warehouses', name: 'Central' });
  const loc = apply('master', { kind: 'locations', name: 'A-01', warehouse: wh });
  const prod = apply('product', { sku: 'WAL-001', name: 'Concurrencia', category: cat, unit, cost: '5', minimum: '1' });
  apply('move', { kind: 'in', product: prod, location: loc, quantity: '20', note: 'Saldo inicial' });
  db.close();

  const workerCode = `
    import { workerData, parentPort } from 'node:worker_threads';
    import { open, mutate, key } from ${JSON.stringify(new URL('../inventory.mjs', import.meta.url).href)};
    const db = open(workerData.dbPath);
    let ok = 0, conflicts = 0;
    try {
      for (let i = 0; i < 15; i++) {
        try {
          mutate(db, { id: 1, role: 'admin' }, 'move', {
            request: key(), kind: 'out', product: workerData.prod, location: workerData.loc,
            quantity: '1', note: 'W' + workerData.id + '-' + i
          });
          ok++;
        } catch (err) {
          if (err.status === 409) conflicts++;
          else throw err;
        }
      }
      parentPort.postMessage({ ok, conflicts });
    } finally { db.close(); }
  `;

  const runWorker = id => new Promise((resolve, reject) => {
    const w = new Worker(workerCode, { eval: true, workerData: { dbPath, prod, loc, id } });
    w.once('message', resolve);
    w.once('error', reject);
  });

  const [r1, r2] = await Promise.all([runWorker(1), runWorker(2)]);
  assert.equal(r1.ok + r2.ok, 20);
  assert.equal(r1.conflicts + r2.conflicts, 10);

  const checkDb = open(dbPath);
  try {
    assert.equal(balance(checkDb, prod, loc).balance, 0);
    validate(checkDb);
  } finally {
    checkDb.close();
  }
});
