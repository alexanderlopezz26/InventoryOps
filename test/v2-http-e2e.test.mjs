import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, one, balance, key } from '../inventory.mjs';
import { server } from '../app.mjs';
import { validate } from '../backup.mjs';

test('v2 Control Center E2E: all pages, REST APIs, multi-format exports & concurrent FEFO withdrawals', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inventoryops-v2-http-'));
  const db = open(join(dir, 'v2.sqlite'));
  const service = server(db);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + service.address().port;

  const setup = await fetch(base + '/setup', {
    method: 'POST', redirect: 'manual',
    headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'AdminV2', password: 'SyntheticV2Password2026!', demo: '1' })
  });
  assert.equal(setup.status, 303);
  const cookie = setup.headers.get('set-cookie').split(';')[0];
  const get = p => fetch(base + p, { headers: { Cookie: cookie } });

  // 1. Every Control Center page renders 200 OK with clean HTML (including unified /alertas & grouped nav)
  const routes = [
    ['/', /Acciones operativas prioritarias/],
    ['/alertas', /Lotes vencidos y próximos a vencer/],
    ['/existencias', /Existencias por lote/],
    ['/reposicion', /Recomendaciones explicables de compra/],
    ['/compras', /Órdenes de compra/],
    ['/almacenes', /Preparación de pedidos y picking/],
    ['/proveedores', /Comparación de proveedores por producto/],
    ['/conteos', /Conteos cíclicos pendientes y vencidos/],
    ['/movimientos', /Trazabilidad de lote \/ serie/],
    ['/pronostico', /Supuestos estadísticos y criterio de selección/],
    ['/simulacion?source=synthetic&days=30', /Comparativa de políticas/],
    ['/analisis', /Reabastecimiento y rotación/],
    ['/planificacion', /Supuestos del escenario/],
    ['/catalogo', /Productos/],
    ['/datos', /Registro de sincronizaciones, reintentos y recuperación/],
    ['/configuracion?verificar=1', /Integridad verificada: esquema v2/],
    ['/admin', /Auditoría/]
  ];
  for (const [route, pattern] of routes) {
    const res = await get(route);
    assert.equal(res.status, 200, `Route ${route} failed`);
    const html = await res.text();
    assert.match(html, pattern, `Route ${route} missing expected content`);
  }

  // 2. All v2 REST API endpoints return valid JSON
  const parseRes = await (await get('/api/v1/parse-barcode?code=' + encodeURIComponent('(01)07500000001062(10)LOTE-26A(17)271231') + '&location=1')).json();
  assert.equal(parseRes.parsed.format, 'gs1-128');
  assert.equal(parseRes.parsed.lotCode, 'LOTE-26A');
  assert.equal(parseRes.data[0].sku, 'LOT-001');

  for (const apiPath of [
    '/api/v1/lots', '/api/v1/expiring?days=30', '/api/v1/suppliers',
    '/api/v1/orders', '/api/v1/replenishment', '/api/v1/forecast?horizon=7',
    '/api/v1/simulation?source=synthetic&days=30', '/api/v1/integrations/runs'
  ]) {
    const res = await get(apiPath);
    assert.equal(res.status, 200, `API ${apiPath} failed`);
    const body = await res.json();
    assert.ok(body && typeof body === 'object');
  }

  // 2b. Authenticated JSON REST integration import (dryRun + transactional commit + idempotency + retry)
  const unauthPost = await fetch(base + '/api/v1/integrations/import', {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectorType: 'pos_sales', mode: 'pos_sales', payload: 'sku,location,quantity,ticket\nEMP-001,A-01,1,REST-1', dryRun: true })
  });
  assert.equal(unauthPost.status, 401);

  const restDry = await fetch(base + '/api/v1/integrations/import', {
    method: 'POST', headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectorType: 'pos_sales', mode: 'pos_sales', payload: 'sku,location,quantity,ticket\nEMP-001,A-01,1,REST-DRY-1', dryRun: true })
  });
  assert.equal(restDry.status, 200);
  const dryJson = await restDry.json();
  assert.equal(dryJson.status, 'validated');
  assert.equal(dryJson.importedRows, 0);

  const emp1Before = balance(db, 1, 1).balance;
  const restCommit = await fetch(base + '/api/v1/integrations/import', {
    method: 'POST', headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectorType: 'pos_sales', mode: 'pos_sales', payload: 'sku,location,quantity,ticket\nEMP-001,A-01,2,REST-COMMIT-1', dryRun: false, idempotencyKey: 'rest-k1' })
  });
  assert.equal(restCommit.status, 200);
  assert.equal((await restCommit.json()).importedRows, 1);
  assert.equal(balance(db, 1, 1).balance, emp1Before - 2000);

  // Repeat with same idempotencyKey does NOT deduct again
  const restRepeat = await fetch(base + '/api/v1/integrations/import', {
    method: 'POST', headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectorType: 'pos_sales', mode: 'pos_sales', payload: 'sku,location,quantity,ticket\nEMP-001,A-01,2,REST-COMMIT-1', dryRun: false, idempotencyKey: 'rest-k1' })
  });
  assert.equal(restRepeat.status, 200);
  assert.equal((await restRepeat.json()).repeated, true);
  assert.equal(balance(db, 1, 1).balance, emp1Before - 2000);

  // Scan-to-pick and scan-to-receive bars rendered on detail pages
  const pickDetailHtml = await (await get('/almacenes?pedido=1')).text();
  assert.match(pickDetailHtml, /data-scan-mode="pick"/);
  const orderDetailHtml = await (await get('/compras?orden=1')).text();
  assert.match(orderDetailHtml, /data-scan-mode="receive"/);

  // 3. Multi-format exports: Excel XML, Orders CSV, Odoo JSON, ERPNext JSON, Simulation CSV
  const excelRes = await get('/export/excel');
  assert.equal(excelRes.status, 200);
  assert.match(excelRes.headers.get('content-disposition'), /inventoryops-reporte\.xls/);
  assert.match(await excelRes.text(), /<Workbook/);

  const odooRes = await get('/export/odoo');
  assert.equal(odooRes.status, 200);
  assert.ok(Array.isArray((await odooRes.json())['product.product']));

  const erpRes = await get('/export/erpnext');
  assert.equal(erpRes.status, 200);
  assert.ok(Array.isArray((await erpRes.json()).Item));

  const simCsvRes = await get('/export/simulation?source=synthetic&days=30');
  assert.equal(simCsvRes.status, 200);
  assert.match(await simCsvRes.text(), /nivel_servicio_pct/);

  // 4. Concurrency test on FEFO lot-tracked product: 50 simultaneous 1-unit withdrawals against 39 total units (15 + 24)
  const movHtml = await (await get('/movimientos')).text();
  const csrf = movHtml.match(/name="csrf" value="([a-f0-9]+)"/)?.[1];
  assert.ok(csrf);
  const lotProd = one(db, "SELECT id FROM products WHERE sku='LOT-001'").id;
  const startingBalance = balance(db, lotProd, 1).balance;
  assert.equal(startingBalance, 39000);

  const postMove = idx => fetch(base + '/move', {
    method: 'POST', redirect: 'manual',
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      csrf, request: key(), kind: 'out', product: String(lotProd), location: '1', quantity: '1', note: `FEFO-race-${idx}`
    })
  });
  const race = await Promise.all(Array.from({ length: 50 }, (_, i) => postMove(i)));
  assert.equal(race.filter(r => r.status === 303).length, 39);
  assert.equal(race.filter(r => r.status === 409).length, 11);
  assert.equal(balance(db, lotProd, 1).balance, 0);
  validate(db);
});
