import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { open } from '../inventory.mjs';
import { server } from '../app.mjs';
import { renderDocument, themeControl } from '../ui.mjs';

function loadI18nContext() {
  const source = readFileSync(new URL('../i18n.js', import.meta.url), 'utf8');
  const ctx = {
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      cookie: '',
      title: 'Resumen — InventoryOps',
      documentElement: { dataset: {} },
      querySelectorAll: () => [],
    },
    globalThis: {},
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(source, ctx);
  return ctx.InventoryOpsI18n;
}

test('i18n dictionary has exact ES/EN parity and non-empty values', () => {
  const { DICT, PHRASE_MAP, PHRASE_PATTERNS } = loadI18nContext();
  assert.deepEqual(Object.keys(DICT.es).sort(), Object.keys(DICT.en).sort());
  for (const k of Object.keys(DICT.es)) {
    assert.ok(String(DICT.es[k]).trim().length > 0);
    assert.ok(String(DICT.en[k]).trim().length > 0);
  }
  assert.ok(Object.keys(PHRASE_MAP).length >= 250);
  for (const [es, en] of Object.entries(PHRASE_MAP)) {
    assert.ok(String(es).trim().length > 0);
    assert.ok(String(en).trim().length > 0);
  }
  assert.ok(Array.isArray(PHRASE_PATTERNS) && PHRASE_PATTERNS.length >= 30);
});

test('i18n translates dynamic patterns, backend errors, and interpolated labels into English', () => {
  const { translateText } = loadI18nContext();
  const samples = [
    ['Mostrando 1–50 de 120', 'Showing 1–50 of 120'],
    ['Página 2 / 4', 'Page 2 / 4'],
    ['Escenario — PRO-001', 'Scenario — PRO-001'],
    ['Cálculo — PRO-001', 'Calculation — PRO-001'],
    ['Entrega 2026-12-30', 'Due 2026-12-30'],
    ['PRO-001 (pendiente 5)', 'PRO-001 (pending 5)'],
    ['Existencias insuficientes. Disponible: 3.', 'Insufficient stock. Available: 3.'],
    ['Registro 4: SKU duplicado (ABC-1).', 'Row 4: Duplicate SKU (ABC-1).'],
    ['Diario WAL / Claves foráneas ON', 'Journal WAL / Foreign keys ON'],
    ['12 productos', '12 products'],
    ['3 ubicaciones', '3 locations'],
    ['Ver calendario completo (42 días)', 'View full schedule (42 days)'],
    ['Usuario o contraseña incorrectos.', 'Invalid username or password.'],
    ['Estado de la base de datos', 'Database status'],
    ['Volver al inicio', 'Back to home'],
    ['Todas las existencias, órdenes abiertas, lotes FEFO y conteos cíclicos están al día.', 'All stock balances, open orders, FEFO lots, and cycle counts are up to date.'],
    ['Solo un administrador puede importar catálogos externos.', 'Only an administrator can import external catalogs.'],
    ['Tu rol no permite ejecutar integraciones.', 'Your role does not permit running integrations.'],
  ];
  for (const [es, expectedEn] of samples) {
    assert.equal(translateText(es, 'en'), expectedEn);
  }
});

test('rendered UI includes explicit language and theme dropdowns and brand icon assets', () => {
  const html = renderDocument('Resumen', themeControl());
  assert.ok(html.includes('data-lang-select'));
  assert.ok(html.includes('data-theme-select'));
  assert.ok(html.includes('/favicon.svg'));
  assert.ok(html.includes('/i18n.js'));
  assert.ok(existsSync(new URL('../favicon.svg', import.meta.url)));
  assert.ok(existsSync(new URL('../launcher/InventoryOps.ico', import.meta.url)));
});

test('ui-preferences endpoint persists language/theme locally and HTML 404 renders localized recovery page', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'inventoryops-i18n-'));
  const db = open(join(directory, 'local.sqlite'));
  const service = server(db, { dataDir: directory });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + service.address().port;

  // Save preferences to config/ui-preferences.json
  const saveRes = await fetch(base + '/__ui_preferences', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ language: 'en', theme: 'dark' }),
  });
  assert.equal(saveRes.status, 200);
  const saved = await saveRes.json();
  assert.deepEqual(saved, { language: 'en', theme: 'dark' });

  const readRes = await fetch(base + '/__ui_preferences');
  assert.equal(readRes.status, 200);
  assert.deepEqual(await readRes.json(), { language: 'en', theme: 'dark' });

  const prefsDisk = JSON.parse(readFileSync(join(directory, 'config', 'ui-preferences.json'), 'utf8'));
  assert.deepEqual(prefsDisk, { language: 'en', theme: 'dark' });

  // Setup + authenticated HTML 404 renders styled error page with i18n and theme dropdowns
  const setupRes = await fetch(base + '/setup', {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: base },
    body: new URLSearchParams({ name: 'Admin', password: 'Synthetic fixture only' }),
  });
  const sessionCookie = setupRes.headers.get('set-cookie').split(';')[0];
  const errRes = await fetch(base + '/ruta-que-no-existe', {
    headers: { Cookie: sessionCookie, Accept: 'text/html' },
  });
  assert.equal(errRes.status, 404);
  const errHtml = await errRes.text();
  assert.ok(errHtml.includes('data-lang-select'));
  assert.ok(errHtml.includes('data-theme-select'));
  assert.ok(errHtml.includes('/i18n.js'));
  assert.ok(errHtml.includes('Página no encontrada'));
});
