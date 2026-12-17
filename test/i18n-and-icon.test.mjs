import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { renderDocument, themeControl } from '../ui.mjs';

test('i18n dictionary has exact ES/EN parity and non-empty values', () => {
  const source = readFileSync(new URL('../i18n.js', import.meta.url), 'utf8');
  const ctx = {
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      cookie: '',
      documentElement: { dataset: {} },
      querySelectorAll: () => [],
    },
    globalThis: {},
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(source, ctx);
  const { DICT, PHRASE_MAP } = ctx.InventoryOpsI18n;
  assert.deepEqual(Object.keys(DICT.es).sort(), Object.keys(DICT.en).sort());
  for (const k of Object.keys(DICT.es)) {
    assert.ok(String(DICT.es[k]).trim().length > 0);
    assert.ok(String(DICT.en[k]).trim().length > 0);
  }
  assert.ok(Object.keys(PHRASE_MAP).length >= 50);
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
