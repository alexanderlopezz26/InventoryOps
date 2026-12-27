#!/usr/bin/env node
/**
 * Evaluates InventoryOps forecasting baselines against candidate statistical methods
 * on real daily SKU demand from the UCI Online Retail dataset (CC BY 4.0).
 *
 * Strict chronological rolling-origin evaluation (zero lookahead leakage):
 * compares Naive, Seasonal Naive (7d), MA28, Croston-SBA, SES(0.2), and InventoryOps selector
 * across horizons (7d, 14d, 28d) and Syntetos-Boylan demand behavior classes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  classifyDemandBehavior, evaluateForecastMethods,
  ma28HorizonForecast, naiveHorizonForecast, sbaHorizonForecast,
  seasonalNaiveHorizonForecast, sesHorizonForecast
} from '../forecasting.mjs';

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

const calendar = [];
const startMs = Date.parse(minDate + 'T00:00:00Z');
const endMs = Date.parse(maxDate + 'T00:00:00Z');
for (let ms = startMs; ms <= endMs; ms += 86400000) {
  calendar.push(new Date(ms).toISOString().slice(0, 10));
}

const sum = a => a.reduce((s, v) => s + v, 0);
const mean = a => a.length ? sum(a) / a.length : 0;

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
  const cls = classifyDemandBehavior(series);
  eligible.push({ sku, series, activeDays: map.size, spanDays: series.length, behavior: cls.behavior, activeRatio: cls.activeRatio });
}

eligible.sort((a, b) => b.activeDays - a.activeDays || a.sku.localeCompare(b.sku));
const smoothOrErratic = eligible.filter(s => s.activeRatio >= 0.5).slice(0, 100);
const intermittentOrLumpy = eligible.filter(s => s.activeRatio < 0.5 && s.activeRatio >= 0.1).slice(0, 100);
const sample = [...smoothOrErratic, ...intermittentOrLumpy];

const horizons = [7, 14, 28];
const methodKeys = ['naive', 'seasonal_naive', 'ma28', 'croston_sba', 'ses', 'selector'];
const makeBucket = () => Object.fromEntries(methodKeys.map(k => [k, []]));
const report = {};

for (const horizon of horizons) {
  const buckets = {
    all: makeBucket(),
    smooth: makeBucket(),
    erratic: makeBucket(),
    intermittent: makeBucket(),
    lumpy: makeBucket()
  };

  for (const item of sample) {
    const { series, behavior } = item;
    const firstOrigin = Math.max(90, series.length - 90 - horizon);
    const lastOrigin = series.length - horizon;
    for (let origin = firstOrigin; origin <= lastOrigin; origin += 14) {
      const train = series.slice(0, origin);
      const actual = sum(series.slice(origin, origin + horizon));
      const ev = evaluateForecastMethods(train, horizon, { maxOrigins: 20 });
      const preds = {
        naive: naiveHorizonForecast(train, horizon),
        seasonal_naive: seasonalNaiveHorizonForecast(train, horizon),
        ma28: ma28HorizonForecast(train, horizon),
        croston_sba: sbaHorizonForecast(train, horizon) ?? ma28HorizonForecast(train, horizon),
        ses: sesHorizonForecast(train, horizon, 0.2),
        selector: ev.selectedHorizonForecast
      };
      for (const b of [buckets.all, buckets[behavior]].filter(Boolean)) {
        for (const k of methodKeys) b[k].push(preds[k] - actual);
      }
    }
  }

  const summarize = errs => errs.length ? ({
    origins: errs.length,
    maeUnits: Number((mean(errs.map(Math.abs)) / 1000).toFixed(2)),
    rmseUnits: Number((Math.sqrt(mean(errs.map(e => e * e))) / 1000).toFixed(2)),
    biasUnits: Number((mean(errs) / 1000).toFixed(2))
  }) : null;

  report[`horizon_${horizon}d`] = Object.fromEntries(
    Object.entries(buckets).map(([group, b]) => [
      group,
      Object.fromEntries(methodKeys.map(k => [k, summarize(b[k])]))
    ])
  );
}

console.log(JSON.stringify({
  dataset: 'UCI Online Retail (CC BY 4.0)',
  calendarDays: calendar.length,
  eligibleSkus: eligible.length,
  evaluatedSkus: sample.length,
  behaviorCounts: sample.reduce((acc, s) => { acc[s.behavior] = (acc[s.behavior] ?? 0) + 1; return acc; }, {}),
  results: report
}, null, 2));
