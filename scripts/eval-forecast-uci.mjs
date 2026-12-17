#!/usr/bin/env node
/**
 * Evaluates InventoryOps forecasting baselines against candidate statistical methods
 * on real daily SKU demand from the UCI Online Retail dataset (CC BY 4.0).
 *
 * Run `python scripts/fetch-uci-retail.py` first to populate `.cache/datasets/uci-online-retail/`.
 * Strict temporal rolling-origin evaluation: every forecast uses only strictly prior days.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { forecast, intermittentRate } from '../planning.mjs';

const csvPath = resolve('.cache/datasets/uci-online-retail/daily_demand.csv');
if (!existsSync(csvPath)) {
  console.error('Dataset no encontrado. Ejecuta primero: python scripts/fetch-uci-retail.py');
  process.exit(1);
}

const lines = readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
const bySku = new Map();
let minDate = '9999-99-99', maxDate = '0000-00-00';

for (let i = 1; i < lines.length; i++) {
  const parts = lines[i].split(',');
  const sku = parts[0];
  const date = parts[1];
  const qty = Number(parts[2]);
  if (!sku || !date || !Number.isFinite(qty) || qty <= 0) continue;
  if (date < minDate) minDate = date;
  if (date > maxDate) maxDate = date;
  let map = bySku.get(sku);
  if (!map) { map = new Map(); bySku.set(sku, map); }
  map.set(date, (map.get(date) ?? 0) + qty);
}

// Build complete calendar from minDate to maxDate
const calendar = [];
const startMs = Date.parse(minDate + 'T00:00:00Z');
const endMs = Date.parse(maxDate + 'T00:00:00Z');
for (let ms = startMs; ms <= endMs; ms += 86400000) {
  calendar.push(new Date(ms).toISOString().slice(0, 10));
}

const sum = a => a.reduce((s, v) => s + v, 0);
const mean = a => a.length ? sum(a) / a.length : 0;

function sesRate(history, alpha = 0.2) {
  let level = history[0];
  for (let i = 1; i < history.length; i++) {
    level = alpha * history[i] + (1 - alpha) * level;
  }
  return level;
}

function ma28Rate(history) {
  return mean(history.slice(-28));
}

function median28Rate(history) {
  const s = [...history.slice(-28)].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Select diverse real SKUs with at least 120 days of span and >= 20 active sales days
const eligible = [];
for (const [sku, map] of bySku) {
  if (map.size < 20) continue;
  const dates = [...map.keys()].sort();
  const firstIdx = calendar.indexOf(dates[0]);
  const lastIdx = calendar.indexOf(dates.at(-1));
  if (lastIdx - firstIdx < 120) continue;
  const series = [];
  for (let i = firstIdx; i <= lastIdx; i++) {
    series.push(Math.round((map.get(calendar[i]) ?? 0) * 1000));
  }
  const activeRatio = map.size / series.length;
  eligible.push({ sku, series, activeDays: map.size, spanDays: series.length, activeRatio });
}

// Sort deterministically and evaluate a representative sample of 200 SKUs (mix of smooth & intermittent)
eligible.sort((a, b) => b.activeDays - a.activeDays || a.sku.localeCompare(b.sku));
const smooth = eligible.filter(s => s.activeRatio >= 0.5).slice(0, 100);
const intermittent = eligible.filter(s => s.activeRatio < 0.5 && s.activeRatio >= 0.1).slice(0, 100);
const sample = [...smooth, ...intermittent];

const horizons = [7, 14];
const report = {};

for (const horizon of horizons) {
  const buckets = {
    all: { ma28: [], sba_sel: [], ses02: [], ses01: [], ses_sel: [] },
    smooth: { ma28: [], sba_sel: [], ses02: [], ses01: [], ses_sel: [] },
    intermittent: { ma28: [], sba_sel: [], ses02: [], ses01: [], ses_sel: [] }
  };

  for (const item of sample) {
    const group = item.activeRatio >= 0.5 ? 'smooth' : 'intermittent';
    const { series } = item;
    // Out-of-sample test origins: last 90 days (every 14 days), strictly after >= 90 days of history
    const firstOrigin = Math.max(90, series.length - 90 - horizon);
    const lastOrigin = series.length - horizon;
    for (let origin = firstOrigin; origin <= lastOrigin; origin += 14) {
      const train = series.slice(0, origin);
      const actual = sum(series.slice(origin, origin + horizon));

      const ma28Pred = ma28Rate(train) * horizon;
      const currentRes = forecast(train, horizon);
      const currentPred = currentRes.rate * horizon;
      const ses02Pred = sesRate(train, 0.2) * horizon;
      const ses01Pred = sesRate(train, 0.1) * horizon;

      // Candidate selector: include SES(0.2) alongside MA28 and SBA on the same rolling origins
      const lastTrain = train.length - horizon;
      const sesErrs = [], maErrs = [];
      for (let o = Math.max(28, lastTrain - 27); o <= lastTrain; o++) {
        const sub = train.slice(0, o);
        const act = sum(train.slice(o, o + horizon));
        maErrs.push(Math.abs(ma28Rate(sub) * horizon - act));
        sesErrs.push(Math.abs(sesRate(sub, 0.2) * horizon - act));
      }
      let bestRate = currentRes.rate;
      const bestCurrentMae = currentRes.method === 'sba' ? currentRes.sba?.mae : currentRes.average?.mae;
      const sesMae = sesErrs.length >= 8 ? mean(sesErrs) : null;
      if (sesMae !== null && (bestCurrentMae === null || sesMae < bestCurrentMae)) {
        bestRate = sesRate(train, 0.2);
      }
      const sesSelPred = bestRate * horizon;

      for (const b of [buckets.all, buckets[group]]) {
        b.ma28.push(ma28Pred - actual);
        b.sba_sel.push(currentPred - actual);
        b.ses02.push(ses02Pred - actual);
        b.ses01.push(ses01Pred - actual);
        b.ses_sel.push(sesSelPred - actual);
      }
    }
  }

  const summarize = errs => ({
    origins: errs.length,
    maeUnits: Number((mean(errs.map(Math.abs)) / 1000).toFixed(2)),
    rmseUnits: Number((Math.sqrt(mean(errs.map(e => e * e))) / 1000).toFixed(2)),
    biasUnits: Number((mean(errs) / 1000).toFixed(2))
  });

  report[`horizon_${horizon}d`] = {
    all: Object.fromEntries(Object.entries(buckets.all).map(([k, v]) => [k, summarize(v)])),
    smooth: Object.fromEntries(Object.entries(buckets.smooth).map(([k, v]) => [k, summarize(v)])),
    intermittent: Object.fromEntries(Object.entries(buckets.intermittent).map(([k, v]) => [k, summarize(v)]))
  };
}

console.log(JSON.stringify({
  dataset: 'UCI Online Retail (CC BY 4.0)',
  calendarDays: calendar.length,
  eligibleSkus: eligible.length,
  evaluatedSkus: sample.length,
  smoothSkus: smooth.length,
  intermittentSkus: intermittent.length,
  results: report
}, null, 2));
