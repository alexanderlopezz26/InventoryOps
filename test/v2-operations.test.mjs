import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, all, one, run, mutate, balance, key, day, offset, transaction, SCHEMA_VERSION } from '../inventory.mjs';
import { validate, makeBackup, restore } from '../backup.mjs';
import { parseBarcode, validateGtin, validateSscc } from '../barcode.mjs';
import { availableLots, expiringLotsReport, lotBalance, productTraceability } from '../traceability.mjs';
import { cycleCountDueList, pickOrderDetail, resolveScannedBarcode, warehouseLocationsOverview } from '../warehouse.mjs';
import { applyOrderConstraints, compareSuppliersForProduct, nextSupplyDates, supplierScorecards } from '../procurement.mjs';
import { classifyDemandBehavior, evaluateForecastMethods, safetyStockWithLeadVariability } from '../forecasting.mjs';
import { optimizeProcurement } from '../optimization.mjs';
import { buildSimulationDataset, runPolicySimulation } from '../simulator.mjs';
import {
  buildExcelWorkbookXml, createSqliteIntegrationAdapter, executeIntegrationImport,
  exportErpNextBundle, exportOdooBundle, parseExcelWorkbookXml, retryIntegrationRun
} from '../integrations.mjs';
import { seedDemo } from '../demo.mjs';

function makeFixture(t) {
  const db = open(':memory:');
  t.after(() => db.close());
  run(db, "INSERT INTO users(name,password,role) VALUES('Admin','unused','admin')");
  const actor = { id: 1, role: 'admin' };
  const apply = (action, input, at) => mutate(db, actor, action, { request: key(), ...input }, at).id;
  const cat = apply('master', { kind: 'categories', name: 'Insumos' });
  const unit = apply('master', { kind: 'units', name: 'pieza' });
  const sup1 = apply('master', { kind: 'suppliers', name: 'Prov Uno', lead: '7', lead_std_days: '1.5', currency: 'MXN', order_days: '1,3,5', delivery_days: '2,4' });
  const sup2 = apply('master', { kind: 'suppliers', name: 'Prov Dos', lead: '4', lead_std_days: '0.5', currency: 'USD', order_days: '1,2,3,4,5', delivery_days: '1,2,3,4,5' });
  const wh = apply('master', { kind: 'warehouses', name: 'Principal' });
  const loc1 = apply('master', { kind: 'locations', name: 'A-01', warehouse: wh, zone: 'Z1', aisle: 'P1', rack: 'R1', position: 'N1', location_type: 'picking', capacity: '500' });
  const loc2 = apply('master', { kind: 'locations', name: 'B-01', warehouse: wh, zone: 'Z2', location_type: 'storage', capacity: '1000' });
  return { db, actor, apply, cat, unit, sup1, sup2, wh, loc1, loc2 };
}

test('Obj 1: Lot FEFO/FIFO allocation, expiry blocking, serial lifecycle, immutable triggers & backup validation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'inventoryops-v2-trace-'));
  const dbPath = join(dir, 'trace.sqlite');
  const db = open(dbPath);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  run(db, "INSERT INTO users(name,password,role) VALUES('Admin','unused','admin')");
  const actor = { id: 1, role: 'admin' };
  const apply = (action, input, at) => mutate(db, actor, action, { request: key(), ...input }, at).id;
  const cat = apply('master', { kind: 'categories', name: 'Químicos' });
  const unit = apply('master', { kind: 'units', name: 'unidad' });
  const wh = apply('master', { kind: 'warehouses', name: 'Central' });
  const loc1 = apply('master', { kind: 'locations', name: 'A-01', warehouse: wh });
  const loc2 = apply('master', { kind: 'locations', name: 'B-01', warehouse: wh });

  const fefoSku = apply('product', {
    sku: 'FEFO-01', name: 'Adhesivo técnico', category: cat, unit, cost: '50.00', minimum: '5',
    tracking_mode: 'lot', allocation_policy: 'FEFO', shelf_life_days: '60'
  });

  // Lot-tracked product must require lot_code on inbound
  assert.throws(() => apply('move', { kind: 'in', product: fefoSku, location: loc1, quantity: '5', note: 'Sin lote' }), /código de lote/);

  const expExpired = day(offset(new Date(), -2));
  const expSoon = day(offset(new Date(), 10));
  const expLater = day(offset(new Date(), 60));

  apply('move', { kind: 'in', product: fefoSku, location: loc1, quantity: '3', note: 'Lote vencido', lot_code: 'L-OLD', expiry_date: expExpired });
  apply('move', { kind: 'in', product: fefoSku, location: loc1, quantity: '4', note: 'Lote próximo', lot_code: 'L-SOON', expiry_date: expSoon });
  apply('move', { kind: 'in', product: fefoSku, location: loc1, quantity: '6', note: 'Lote nuevo', lot_code: 'L-NEW', expiry_date: expLater });

  // Conflicting expiry date on existing lot is rejected
  assert.throws(() => apply('move', {
    kind: 'in', product: fefoSku, location: loc1, quantity: '1', note: 'Conflicto', lot_code: 'L-SOON', expiry_date: expLater
  }), /fecha de vencimiento/);

  // Normal outbound uses FEFO skipping expired L-OLD: consumes 4 from L-SOON and 2 from L-NEW
  apply('move', { kind: 'out', product: fefoSku, location: loc1, quantity: '6', note: 'Consumo FEFO' });
  const lotOldId = one(db, "SELECT id FROM lots WHERE lot_code='L-OLD'").id;
  const lotSoonId = one(db, "SELECT id FROM lots WHERE lot_code='L-SOON'").id;
  const lotNewId = one(db, "SELECT id FROM lots WHERE lot_code='L-NEW'").id;
  assert.equal(lotBalance(db, fefoSku, loc1, lotOldId).balance, 3000);
  assert.equal(lotBalance(db, fefoSku, loc1, lotSoonId).balance, 0);
  assert.equal(lotBalance(db, fefoSku, loc1, lotNewId).balance, 4000);

  // Explicit outbound of expired lot is blocked, while adjust_out (write-off) succeeds
  assert.throws(() => apply('move', { kind: 'out', product: fefoSku, location: loc1, quantity: '1', note: 'Intento vencido', lot_code: 'L-OLD' }), /venció/);
  apply('move', { kind: 'adjust_out', product: fefoSku, location: loc1, quantity: '3', note: 'Merma por caducidad', lot_code: 'L-OLD' });
  assert.equal(lotBalance(db, fefoSku, loc1, lotOldId).balance, 0);

  // Transfer conserves lot balance across locations
  apply('move', { kind: 'transfer', product: fefoSku, location: loc1, destination: loc2, quantity: '2', note: 'Traslado lote' });
  assert.equal(lotBalance(db, fefoSku, loc1, lotNewId).balance, 2000);
  assert.equal(lotBalance(db, fefoSku, loc2, lotNewId).balance, 2000);
  assert.equal(availableLots(db, fefoSku, loc2, 'FEFO').length, 1);

  // Serial-tracked product lifecycle
  const serSku = apply('product', {
    sku: 'SER-100', name: 'Escáner industrial', category: cat, unit, cost: '400', minimum: '1',
    tracking_mode: 'serial', allocation_policy: 'FIFO'
  });
  assert.throws(() => apply('move', { kind: 'in', product: serSku, location: loc1, quantity: '2', note: 'Faltan series', serial_codes: 'S1' }), /exactamente 2/);
  apply('move', { kind: 'in', product: serSku, location: loc1, quantity: '2', note: 'Alta series', serial_codes: 'S-101,S-102' });
  apply('move', { kind: 'transfer', product: serSku, location: loc1, destination: loc2, quantity: '1', note: 'Traslado serie', serial_codes: 'S-101' });
  apply('move', { kind: 'out', product: serSku, location: loc2, quantity: '1', note: 'Entrega cliente', serial_codes: 'S-101' });
  const tr = productTraceability(db, serSku);
  assert.equal(tr.serials.find(s => s.serial_code === 'S-101').status, 'shipped');
  assert.equal(tr.serials.find(s => s.serial_code === 'S-102').status, 'in_stock');
  assert.ok(tr.serialHistory.length >= 4);

  // Immutable triggers protect lot_ledger and serial_events
  assert.throws(() => run(db, 'UPDATE lot_ledger SET delta=0'), /immutable lot ledger/);
  assert.throws(() => run(db, 'DELETE FROM lot_ledger'), /immutable lot ledger/);
  assert.throws(() => run(db, "UPDATE serial_events SET note='x'"), /immutable serial audit/);
  assert.throws(() => run(db, 'DELETE FROM serial_events'), /immutable serial audit/);

  // Backup and restore verify v2 lot & ledger integrity
  validate(db);
  const snap = join(dir, 'v2.sqlite');
  const rec = join(dir, 'v2-restored.sqlite');
  await makeBackup(dbPath, snap);
  await restore(snap, rec);
  const reopened = open(rec);
  try {
    assert.equal(lotBalance(reopened, fefoSku, loc2, lotNewId).balance, 2000);
    validate(reopened);
  } finally {
    reopened.close();
  }
});

test('Schema migration: v1 SQLite database upgrades losslessly to v2 on open()', t => {
  const dir = mkdtempSync(join(tmpdir(), 'inventoryops-v1-mig-'));
  const v1File = join(dir, 'legacy-v1.sqlite');
  const raw = new DatabaseSync(v1File);
  raw.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, password TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin','operator','reader')), active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))) STRICT;
    CREATE TABLE sessions (token TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL) STRICT;
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, lead INTEGER NOT NULL CHECK (lead BETWEEN 1 AND 365)) STRICT;
    CREATE TABLE warehouses (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
    CREATE TABLE locations (id INTEGER PRIMARY KEY, warehouse INTEGER NOT NULL REFERENCES warehouses(id), name TEXT NOT NULL COLLATE NOCASE, UNIQUE(warehouse,name)) STRICT;
    CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL, category INTEGER NOT NULL REFERENCES categories(id), unit INTEGER NOT NULL REFERENCES units(id), supplier INTEGER REFERENCES suppliers(id), barcode TEXT UNIQUE, cost INTEGER NOT NULL CHECK (cost >= 0), minimum INTEGER NOT NULL CHECK (minimum >= 0), created TEXT NOT NULL) STRICT;
    CREATE TABLE orders (id INTEGER PRIMARY KEY, supplier INTEGER NOT NULL REFERENCES suppliers(id), location INTEGER NOT NULL REFERENCES locations(id), created TEXT NOT NULL, due TEXT NOT NULL, note TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1))) STRICT;
    CREATE TABLE order_lines (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), product INTEGER NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK(quantity > 0), received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND quantity), UNIQUE(order_id,product)) STRICT;
    CREATE TABLE operations (id INTEGER PRIMARY KEY, request TEXT NOT NULL UNIQUE, actor INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL, at TEXT NOT NULL, note TEXT NOT NULL, entity INTEGER, fingerprint TEXT NOT NULL) STRICT;
    CREATE TABLE ledger (id INTEGER PRIMARY KEY, operation INTEGER NOT NULL REFERENCES operations(id), product INTEGER NOT NULL REFERENCES products(id), location INTEGER NOT NULL REFERENCES locations(id), delta INTEGER NOT NULL, balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000), prior INTEGER, counted INTEGER, order_line INTEGER REFERENCES order_lines(id), UNIQUE(operation,product,location)) STRICT;
    INSERT INTO users(name,password,role) VALUES('LegacyAdmin','unused','admin');
    INSERT INTO categories(name) VALUES('General');
    INSERT INTO units(name) VALUES('pieza');
    INSERT INTO warehouses(name) VALUES('Bodega');
    INSERT INTO locations(warehouse,name) VALUES(1,'A-1');
    INSERT INTO products(sku,name,category,unit,cost,minimum,created) VALUES('LEG-1','Legacy Item',1,1,1000,5000,'2025-01-01T00:00:00Z');
    INSERT INTO operations(request,actor,action,at,note,entity,fingerprint) VALUES('r1',1,'in','2025-01-02T00:00:00Z','Init',1,'fp');
    INSERT INTO ledger(operation,product,location,delta,balance) VALUES(1,1,1,15000,15000);
    PRAGMA user_version=1;
  `);
  raw.close();

  const migrated = open(v1File);
  t.after(() => {
    migrated.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(one(migrated, 'PRAGMA user_version').user_version, SCHEMA_VERSION);
  assert.equal(balance(migrated, 1, 1).balance, 15000);
  const p = one(migrated, 'SELECT tracking_mode, allocation_policy, priority FROM products WHERE id=1');
  assert.deepEqual({ ...p }, { tracking_mode: 'none', allocation_policy: 'FIFO', priority: 'normal' });
  validate(migrated);
});

test('Obj 2: Barcode GTIN/GS1-128 parser, warehouse capacity, cycle count policies and atomic picking', t => {
  const { db, apply, cat, unit, sup1, loc1 } = makeFixture(t);

  // GTIN check digits and GS1-128 AI parsing (parenthesized and raw HID with FNC1 GS separator)
  assert.equal(validateGtin('7501031311309'), true);
  assert.equal(validateGtin('7501031311300'), false);

  const gs1Paren = parseBarcode('(01)07501031311309(10)LOT-26A(11)260115(17)270200(21)SER9981(30)12');
  assert.equal(gs1Paren.format, 'gs1-128');
  assert.equal(gs1Paren.gtin, '07501031311309');
  assert.equal(gs1Paren.gtinValid, true);
  assert.equal(gs1Paren.lotCode, 'LOT-26A');
  assert.equal(gs1Paren.mfgDate, '2026-01-15');
  assert.equal(gs1Paren.expiryDate, '2027-02-28'); // DD=00 -> last day of Feb 2027
  assert.equal(gs1Paren.serialCode, 'SER9981');
  assert.equal(gs1Paren.quantity, 12);
  assert.equal(gs1Paren.certified, false);

  const gs1Raw = parseBarcode(']C1010750103131130910BATCH77\x1d1727123121SN42');
  assert.equal(gs1Raw.format, 'gs1-128');
  assert.equal(gs1Raw.lotCode, 'BATCH77');
  assert.equal(gs1Raw.expiryDate, '2027-12-31');
  assert.equal(gs1Raw.serialCode, 'SN42');

  const prod = apply('product', {
    sku: 'EAN-1', name: 'Producto GTIN', category: cat, unit, supplier: sup1,
    barcode: '7501031311309', cost: '20', minimum: '5', tracking_mode: 'lot', allocation_policy: 'FEFO'
  });
  apply('move', { kind: 'in', product: prod, location: loc1, quantity: '20', note: 'Recepción lote', lot_code: 'LOT-26A', expiry_date: day(offset(new Date(), 45)) });

  const resolved = resolveScannedBarcode(db, '(01)07501031311309(10)LOT-26A(17)270630', loc1);
  assert.equal(resolved.exact, true);
  assert.equal(resolved.data[0].id, prod);

  const whOverview = warehouseLocationsOverview(db);
  const locOverview = whOverview.find(l => l.id === loc1);
  assert.equal(locOverview.positionCode, 'Z1-P1-R1-N1');
  assert.equal(locOverview.occupiedStorage, 20000);
  assert.ok(locOverview.utilizationPct > 0);

  // Cycle count policy detects uncounted product
  apply('cycle-policy', { name: 'Todos 15 días', scope_type: 'all', scope_value: '', frequency_days: '15' });
  const due = cycleCountDueList(db);
  assert.ok(due.some(d => d.product === prod && d.overdue));

  // Pick order preparation and atomic dispatch
  const pickId = apply('pick-create', { reference: 'PK-TEST-1', location: loc1, priority: 'high', lines: [{ product: prod, quantity: '6' }] });
  const detail = pickOrderDetail(db, pickId);
  assert.equal(detail.lines[0].suggestedLots[0].lot_code, 'LOT-26A');
  apply('pick-update', { id: pickId, line: detail.lines[0].id, picked: '6', lot_id: detail.lines[0].suggestedLots[0].lot_id });
  apply('pick-dispatch', { id: pickId, note: 'Despacho cliente' });
  assert.equal(balance(db, prod, loc1).balance, 14000);
  // Double dispatch must fail with 409
  assert.throws(() => apply('pick-dispatch', { id: pickId, note: 'Doble despacho' }), /no está disponible/);
  validate(db);
});

test('Obj 3: Multi-supplier catalog, MOQ/multiples, supply calendar, scorecards & supplier comparison', t => {
  const { db, apply, cat, unit, sup1, sup2, loc1 } = makeFixture(t);
  const p = apply('product', { sku: 'SUP-SKU', name: 'Tornillo especial', category: cat, unit, supplier: sup1, cost: '10', minimum: '10' });

  // MOQ & pack multiple constraints
  assert.deepEqual(applyOrderConstraints(3000, 10000, 5000), { quantity: 10000, appliedMoq: true, appliedMultiple: false });
  assert.deepEqual(applyOrderConstraints(12000, 10000, 5000), { quantity: 15000, appliedMoq: false, appliedMultiple: true });

  // Supply calendar: 2026-01-03 is Saturday (6) -> next allowed order day '1,3,5' is Monday 2026-01-05; +3d = Thu 2026-01-08 (delivery allowed '2,4')
  const sched = nextSupplyDates(new Date('2026-01-03T10:00:00Z'), 3, '1,3,5', '2,4');
  assert.equal(sched.orderDate, '2026-01-05');
  assert.equal(sched.expectedDeliveryDate, '2026-01-08');

  apply('supplier-product', { supplier_id: sup1, product_id: p, unit_price: '10.00', currency: 'MXN', moq: '20', pack_multiple: '10', lead_days: '7', lead_std_days: '1.5', preferred: '1' });
  apply('supplier-product', { supplier_id: sup2, product_id: p, unit_price: '9.20', currency: 'USD', moq: '10', pack_multiple: '5', lead_days: '4', lead_std_days: '0.5', preferred: '0' });

  // Create order & receive with rejected discrepancy
  const oid = apply('order', { supplier: sup1, location: loc1, lines: [{ product: p, quantity: '20' }], note: 'OC prueba' });
  const lineId = one(db, 'SELECT id FROM order_lines WHERE order_id=?', oid).id;
  apply('receive', { line: lineId, quantity: '18', rejected: '2', discrepancy_note: '2 cajas dañadas', note: 'REM-001' });

  const cards = supplierScorecards(db);
  const c1 = cards.find(s => s.id === sup1);
  assert.equal(c1.fillRatePct, 90);
  assert.equal(c1.onTimeRatePct, 100);
  assert.equal(c1.discrepancyLines, 1);

  const comp = compareSuppliersForProduct(db, p, { dailyDemand: 4000 });
  assert.equal(comp.length, 2);
  assert.equal(comp[0].recommended, true);
  assert.ok(comp.some(c => c.supplierId === sup1) && comp.some(c => c.supplierId === sup2));
});

test('Obj 4: Chronological forecasting (Naive, Seasonal Naive, MA28, Croston-SBA, SES) & lead-time variability', () => {
  // Strong weekly seasonal pattern: on non-7-multiple horizon (3d), seasonal_naive has MAE=0 and beats ma28 by >15%
  const weekly = Array.from({ length: 84 }, (_, i) => [1000, 1000, 1000, 2000, 6000, 7000, 500][i % 7]);
  const evWeekly = evaluateForecastMethods(weekly, 3);
  assert.equal(evWeekly.methods.seasonal_naive.score.mae, 0);
  assert.equal(evWeekly.bestMethod, 'seasonal_naive');
  assert.equal(classifyDemandBehavior(weekly).behavior, 'erratic');

  // Periodic intermittent pattern: Croston-SBA competes and classifies as intermittent
  const intermittent = Array.from({ length: 90 }, (_, i) => (i + 1) % 4 === 0 ? 4000 : 0);
  assert.equal(classifyDemandBehavior(intermittent).behavior, 'intermittent');
  const evInt = evaluateForecastMethods(intermittent, 7);
  assert.ok(evInt.methods.croston_sba.score !== null);
  assert.ok(evInt.intervals.p95 >= evInt.intervals.p80 && evInt.intervals.p80 >= evInt.intervals.p50);

  // Safety stock grows strictly with lead-time variability and service level
  const ssFixed = safetyStockWithLeadVariability({ dailyMean: 5000, dailyStd: 1000, leadDays: 7, leadStdDays: 0, serviceLevel: 0.95 });
  const ssVar = safetyStockWithLeadVariability({ dailyMean: 5000, dailyStd: 1000, leadDays: 7, leadStdDays: 2.5, serviceLevel: 0.95 });
  const ss99 = safetyStockWithLeadVariability({ dailyMean: 5000, dailyStd: 1000, leadDays: 7, leadStdDays: 2.5, serviceLevel: 0.99 });
  assert.ok(ssVar.safetyStock > ssFixed.safetyStock);
  assert.ok(ss99.safetyStock > ssVar.safetyStock);
});

test('Obj 5 & Obj 8: Multi-constraint procurement optimizer, explicit approval gate & business simulator', t => {
  const db = open(':memory:');
  t.after(() => db.close());
  run(db, "INSERT INTO users(name,password,role) VALUES('Admin','unused','admin')");
  const actor = { id: 1, role: 'admin' };
  seedDemo(db, actor);

  // Trigger low stock on EMP-001 and EMP-002 at location 1 so procurement optimizer produces multiple candidates
  const emp1 = one(db, "SELECT id FROM products WHERE sku='EMP-001'").id;
  const emp2 = one(db, "SELECT id FROM products WHERE sku='EMP-002'").id;
  const b1 = balance(db, emp1, 1).balance;
  const b2 = balance(db, emp2, 1).balance;
  mutate(db, actor, 'move', { request: key(), kind: 'out', product: emp1, location: 1, quantity: String((b1 - 5000) / 1000), note: 'Consumo prueba opt' });
  mutate(db, actor, 'move', { request: key(), kind: 'out', product: emp2, location: 1, quantity: String((b2 - 5000) / 1000), note: 'Consumo prueba opt' });

  const beforeOrders = one(db, 'SELECT COUNT(*) AS n FROM orders').n;
  const opt = optimizeProcurement(db, { location: 1, budgetCents: 300000, storageCapacity: 100000, policy: 'risk_first' });
  assert.ok(opt.recommendations.length >= 2);
  assert.ok(opt.totalCostCents <= 300000n);
  assert.ok(opt.totalStorageUnits <= 100000);
  // Optimizer NEVER creates orders automatically
  assert.equal(one(db, 'SELECT COUNT(*) AS n FROM orders').n, beforeOrders);

  // Explicit human approval gate: pending -> approved -> ordered
  const rec = opt.recommendations[0];
  assert.ok(rec && rec.riskResolved && rec.orderDate && rec.expectedDeliveryDate);
  const approvalId = mutate(db, actor, 'approval-create', {
    request: key(), product: rec.productId, supplier: rec.supplierId, location: rec.locationId,
    quantity: String(rec.quantity / 1000), unit_cost: (rec.unitCostCents / 100).toFixed(2),
    currency: rec.currency, order_date: rec.orderDate, due_date: rec.expectedDeliveryDate,
    reason: rec.riskResolved, constraints_json: JSON.stringify(rec.constraintsApplied), policy: 'risk_first'
  }).id;
  assert.equal(one(db, 'SELECT COUNT(*) AS n FROM orders').n, beforeOrders);

  mutate(db, actor, 'approval-decide', { request: key(), id: approvalId, decision: 'approve' });
  assert.equal(one(db, 'SELECT status FROM replenishment_approvals WHERE id=?', approvalId).status, 'approved');
  assert.equal(one(db, 'SELECT COUNT(*) AS n FROM orders').n, beforeOrders);

  const poId = mutate(db, actor, 'approval-decide', { request: key(), id: approvalId, decision: 'order' }).id;
  assert.equal(one(db, 'SELECT COUNT(*) AS n FROM orders').n, beforeOrders + 1);
  assert.equal(one(db, 'SELECT order_id, status FROM replenishment_approvals WHERE id=?', approvalId).order_id, poId);

  // Obj 8: Business Scenario Simulator (both historical and synthetic clearly tagged)
  const histDataset = buildSimulationDataset(db, { source: 'historical', days: 30 });
  assert.equal(histDataset.sourceType, 'historical');
  const histSim = runPolicySimulation(histDataset);
  assert.equal(histSim.policies.length, 4);

  const synthDataset = buildSimulationDataset(db, { source: 'synthetic', days: 60, scenarioPreset: 'expiry_stress', seed: 42 });
  assert.equal(synthDataset.sourceType, 'synthetic');
  const synthSim = runPolicySimulation(synthDataset);
  const basePol = synthSim.policies.find(p => p.code === 'baseline_min');
  const fefoPol = synthSim.policies.find(p => p.code === 'inventoryops_fefo');
  assert.ok(typeof fefoPol.holdingCostCents === 'number');
  assert.ok(typeof fefoPol.committedCapitalCents === 'number');
  assert.ok(typeof fefoPol.immobilizedUnits === 'number');
  assert.ok(fefoPol.immobilizedUnits > 0); // SIM-DEAD archetype is immobilized
  assert.ok(fefoPol.fillRatePct >= basePol.fillRatePct);
});

test('Obj 6: Decoupled integrations (Excel XML, Odoo, ERPNext, mapped CSV, POS sales dedup & run log)', t => {
  const { db, actor, apply, cat, unit, sup1, loc1 } = makeFixture(t);
  const existing = apply('product', { sku: 'POS-1', name: 'Artículo POS', category: cat, unit, supplier: sup1, cost: '15', minimum: '5' });
  apply('move', { kind: 'in', product: existing, location: loc1, quantity: '50', note: 'Stock inicial' });

  // Excel XML multi-sheet generation + formula neutralization + round-trip parse
  const xml = buildExcelWorkbookXml([
    { name: 'Productos', headers: ['codigo', 'descripcion', 'categoria', 'unidad', 'costo', 'minimo'], rows: [['EXT-1', '=CMD()', 'Insumos', 'pieza', 12.5, 4]] }
  ]);
  assert.ok(xml.includes('&apos;=CMD()'));
  const parsedRows = parseExcelWorkbookXml(xml);
  assert.equal(parsedRows.length, 2);
  assert.equal(parsedRows[1][0], 'EXT-1');
  assert.equal(parsedRows[1][1], "'=CMD()");

  const adapter = createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction });

  // Mapped Excel XML dry-run then commit + duplicate skipping on re-run
  const mapping = { sku: 'codigo', name: 'descripcion', category: 'categoria', unit: 'unidad', cost: 'costo', minimum: 'minimo' };
  const dry = executeIntegrationImport(adapter, actor, { connectorType: 'excel_xml', mode: 'catalog', rawPayload: xml, mapping, dryRun: true });
  assert.equal(dry.status, 'validated');
  assert.equal(dry.validRows.length, 1);
  assert.equal(one(db, "SELECT id FROM products WHERE sku='EXT-1'"), undefined);

  const commit = executeIntegrationImport(adapter, actor, { connectorType: 'excel_xml', mode: 'catalog', rawPayload: xml, mapping, dryRun: false });
  assert.equal(commit.status, 'completed');
  assert.equal(commit.importedRows, 1);

  const dupRun = executeIntegrationImport(adapter, actor, { connectorType: 'excel_xml', mode: 'catalog', rawPayload: xml, mapping, dryRun: false });
  assert.equal(dupRun.importedRows, 0);
  assert.equal(dupRun.skippedDuplicates.length, 1);

  // Odoo & ERPNext payload adapters
  const odooJson = JSON.stringify({
    'product.product': [{ default_code: 'ODOO-1', name: 'Caja Odoo', categ_name: 'Insumos', uom_name: 'pieza', standard_price: 45.5 }]
  });
  const odooCommit = executeIntegrationImport(adapter, actor, { connectorType: 'odoo', mode: 'catalog', rawPayload: odooJson, dryRun: false });
  assert.equal(odooCommit.importedRows, 1);

  const erpJson = JSON.stringify({
    Item: [{ item_code: 'ERP-1', item_name: 'Caja ERPNext', item_group: 'Insumos', stock_uom: 'pieza', valuation_rate: 30 }]
  });
  const erpCommit = executeIntegrationImport(adapter, actor, { connectorType: 'erpnext', mode: 'catalog', rawPayload: erpJson, dryRun: false });
  assert.equal(erpCommit.importedRows, 1);

  // POS sales import with duplicate ticket skipping -> auditable 'out' ledger movements
  const posCsv = 'sku,location,quantity,ticket\nPOS-1,A-01,3,TKT-900\nPOS-1,A-01,2,TKT-900';
  const posRes = executeIntegrationImport(adapter, actor, { connectorType: 'pos_sales', mode: 'pos_sales', rawPayload: posCsv, dryRun: false });
  assert.equal(posRes.importedRows, 1);
  assert.equal(posRes.skippedDuplicates.length, 1);
  assert.equal(balance(db, existing, loc1).balance, 47000);

  // Export bundles verify shape
  const odooExp = exportOdooBundle({ products: all(db, 'SELECT p.*, c.name AS category_name, u.name AS unit_name FROM products p JOIN categories c ON c.id=p.category JOIN units u ON u.id=p.unit'), stock: [], orders: [], movements: [] });
  assert.ok(odooExp['product.product'].length >= 4);
  const erpExp = exportErpNextBundle({ products: all(db, 'SELECT p.*, c.name AS category_name, u.name AS unit_name FROM products p JOIN categories c ON c.id=p.category JOIN units u ON u.id=p.unit'), stock: [], orders: [], movements: [] });
  assert.ok(erpExp.Item.length >= 4);
  assert.ok(adapter.listRuns().length >= 5);
  validate(db);
});

test('v2.1: SSCC-18 parsing, transactional POS rollback, real retry/recovery & idempotent REST sync', t => {
  const { db, actor, apply, cat, unit, sup1, loc1 } = makeFixture(t);

  // SSCC-18 validation (AI 00) + combined pallet label (valid Mod-10 check digit for 00614141123456789 is 0)
  assert.equal(validateSscc('006141411234567890'), true);
  assert.equal(validateSscc('006141411234567897'), false);
  const pallet = parseBarcode('(00)006141411234567890(01)07501031311309(10)PLT-01(17)271231');
  assert.equal(pallet.format, 'gs1-128');
  assert.equal(pallet.sscc, '006141411234567890');
  assert.equal(pallet.ssccValid, true);
  assert.equal(pallet.gtin, '07501031311309');
  assert.equal(pallet.lotCode, 'PLT-01');
  assert.equal(pallet.certified, false);

  const standaloneSscc = parseBarcode('006141411234567890');
  assert.equal(standaloneSscc.format, 'sscc');
  assert.equal(standaloneSscc.ssccValid, true);

  // Transactional POS batch: row 1 valid (5 units), row 2 exceeds stock (999 units) -> ENTIRE batch rolls back!
  const p = apply('product', { sku: 'TX-POS', name: 'Producto POS', category: cat, unit, supplier: sup1, cost: '10', minimum: '2' });
  apply('move', { kind: 'in', product: p, location: loc1, quantity: '10', note: 'Saldo inicial' });
  const adapter = createSqliteIntegrationAdapter(db, { all, one, run, mutate, transaction });
  const failingCsv = 'sku,location,quantity,ticket\nTX-POS,A-01,5,TKT-TX1\nTX-POS,A-01,12,TKT-TX2';
  let failedRunId = null;
  try {
    executeIntegrationImport(adapter, actor, { connectorType: 'pos_sales', mode: 'pos_sales', rawPayload: failingCsv, dryRun: false });
    assert.fail('Should throw on insufficient stock');
  } catch (err) {
    assert.match(err.message, /insuficientes/);
    failedRunId = err.runId;
  }
  // Balance must still be 10 (row 1 rolled back atomically!)
  assert.equal(balance(db, p, loc1).balance, 10000);
  assert.ok(failedRunId > 0);
  assert.equal(one(db, 'SELECT status FROM integration_runs WHERE id=?', failedRunId).status, 'failed');

  // Operator replenishes stock, then retries the exact failed run -> succeeds and marks original run as recovered!
  apply('move', { kind: 'in', product: p, location: loc1, quantity: '20', note: 'Reposición antes de reintento' });
  const retried = retryIntegrationRun(adapter, actor, failedRunId);
  assert.equal(retried.status, 'completed');
  assert.equal(retried.importedRows, 2);
  assert.equal(balance(db, p, loc1).balance, 13000); // 30 - 5 - 12 = 13
  const origRun = one(db, 'SELECT status, recovered_by_run FROM integration_runs WHERE id=?', failedRunId);
  assert.equal(origRun.status, 'recovered');
  assert.equal(origRun.recovered_by_run, retried.runId);

  // Idempotency key on executeIntegrationImport prevents double posting
  const okCsv = 'sku,location,quantity,ticket\nTX-POS,A-01,2,TKT-IDEM1';
  const first = executeIntegrationImport(adapter, actor, { connectorType: 'pos_sales', mode: 'pos_sales', rawPayload: okCsv, dryRun: false, idempotencyKey: 'sync-key-01' });
  const second = executeIntegrationImport(adapter, actor, { connectorType: 'pos_sales', mode: 'pos_sales', rawPayload: okCsv, dryRun: false, idempotencyKey: 'sync-key-01' });
  assert.equal(first.importedRows, 1);
  assert.equal(second.repeated, true);
  assert.equal(balance(db, p, loc1).balance, 11000);
  validate(db);
});
