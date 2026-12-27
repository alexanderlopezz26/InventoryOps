import { all, one } from './inventory.mjs';
import { analyze } from './reports.mjs';
import { intermittentRate } from './planning.mjs';

const sum = values => values.reduce((total, v) => total + v, 0);
const mean = values => values.length ? sum(values) / values.length : 0;

// Acklam rational approximation for standard normal inverse CDF (error < 1.15e-9).
export function normalQuantile(p) {
  const clamped = Math.min(0.9995, Math.max(0.5001, Number(p) || 0.95));
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239e0];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838e0, -2.549732539343734e0, 4.374664141464968e0, 2.938163982698783e0];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996e0, 3.754408661907416e0];
  const pHigh = 1 - 0.02425;
  if (clamped <= pHigh) {
    const q = clamped - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - clamped));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

// Syntetos-Boylan demand classification (ADI & CV²).
export function classifyDemandBehavior(history) {
  const n = history.length;
  const nonZero = history.filter(v => v > 0);
  const activeDays = nonZero.length;
  if (n === 0 || activeDays < 2) {
    return { behavior: 'inactive', adi: null, cv2: null, activeDays, activeRatio: n ? activeDays / n : 0, meanDemand: mean(history), stdDemand: 0 };
  }
  const adi = n / activeDays;
  const nzMean = mean(nonZero);
  const nzVar = nonZero.reduce((s, v) => s + (v - nzMean) ** 2, 0) / (nonZero.length - 1);
  const cv2 = nzMean > 0 ? nzVar / (nzMean * nzMean) : 0;
  const allMean = mean(history);
  const stdDemand = n > 1 ? Math.sqrt(history.reduce((s, v) => s + (v - allMean) ** 2, 0) / (n - 1)) : 0;
  let behavior;
  if (adi < 1.32 && cv2 < 0.49) behavior = 'smooth';
  else if (adi < 1.32 && cv2 >= 0.49) behavior = 'erratic';
  else if (adi >= 1.32 && cv2 < 0.49) behavior = 'intermittent';
  else behavior = 'lumpy';
  return {
    behavior,
    adi: Math.round(adi * 100) / 100,
    cv2: Math.round(cv2 * 100) / 100,
    activeDays,
    activeRatio: Math.round((activeDays / n) * 1000) / 1000,
    meanDemand: allMean,
    stdDemand
  };
}

export function naiveHorizonForecast(train, horizon) {
  if (!train.length) return 0;
  return train[train.length - 1] * horizon;
}

export function seasonalNaiveHorizonForecast(train, horizon, period = 7) {
  if (!train.length) return 0;
  if (train.length < period) return mean(train) * horizon;
  let total = 0;
  const base = train.length - period;
  for (let k = 0; k < horizon; k++) {
    total += train[base + (k % period)];
  }
  return total;
}

export function ma28HorizonForecast(train, horizon) {
  return mean(train.slice(-28)) * horizon;
}

export function sesHorizonForecast(train, horizon, alpha = 0.2) {
  if (!train.length) return 0;
  let level = train[0];
  for (let i = 1; i < train.length; i++) level = alpha * train[i] + (1 - alpha) * level;
  return level * horizon;
}

export function sbaHorizonForecast(train, horizon) {
  const rate = intermittentRate(train);
  return rate === null ? null : rate * horizon;
}

function summarizeErrors(errors, actuals) {
  if (!errors.length) return null;
  const absErrors = errors.map(Math.abs);
  const mae = mean(absErrors);
  const rmse = Math.sqrt(mean(errors.map(e => e * e)));
  const bias = mean(errors);
  const totalActual = sum(actuals);
  const wape = totalActual > 0 ? Math.round((sum(absErrors) / totalActual) * 1000) / 10 : null;
  const variance = errors.length > 1 ? errors.reduce((s, e) => s + (e - bias) ** 2, 0) / (errors.length - 1) : 0;
  return {
    origins: errors.length,
    mae,
    rmse,
    bias,
    wape,
    residualStd: Math.sqrt(variance)
  };
}

// Strict chronological rolling-origin evaluation with zero lookahead leakage.
export function evaluateForecastMethods(history, horizon = 7, { minTrain = 28, minOrigins = 8, maxOrigins = 28 } = {}) {
  const lastOrigin = history.length - horizon;
  const startOrigin = Math.max(minTrain, lastOrigin - maxOrigins + 1);
  const buckets = {
    naive: { err: [], act: [] },
    seasonal_naive: { err: [], act: [] },
    ma28: { err: [], act: [] },
    croston_sba: { err: [], act: [] },
    ses: { err: [], act: [] }
  };
  const periodSplit = { early: [], late: [] };
  const midOrigin = startOrigin + Math.floor(Math.max(0, lastOrigin - startOrigin) / 2);

  if (lastOrigin >= startOrigin) {
    for (let origin = startOrigin; origin <= lastOrigin; origin++) {
      const train = history.slice(0, origin);
      const actual = sum(history.slice(origin, origin + horizon));
      const preds = {
        naive: naiveHorizonForecast(train, horizon),
        seasonal_naive: seasonalNaiveHorizonForecast(train, horizon),
        ma28: ma28HorizonForecast(train, horizon),
        croston_sba: sbaHorizonForecast(train, horizon),
        ses: sesHorizonForecast(train, horizon, 0.2)
      };
      for (const [name, pred] of Object.entries(preds)) {
        if (pred === null) continue;
        buckets[name].err.push(pred - actual);
        buckets[name].act.push(actual);
      }
      const periodTarget = origin <= midOrigin ? periodSplit.early : periodSplit.late;
      periodTarget.push({ actual, ma28Err: preds.ma28 - actual, sbaErr: preds.croston_sba !== null ? preds.croston_sba - actual : null });
    }
  }

  const fullForecasts = {
    naive: naiveHorizonForecast(history, horizon),
    seasonal_naive: seasonalNaiveHorizonForecast(history, horizon),
    ma28: ma28HorizonForecast(history, horizon),
    croston_sba: sbaHorizonForecast(history, horizon),
    ses: sesHorizonForecast(history, horizon, 0.2)
  };

  const methods = {};
  for (const name of Object.keys(buckets)) {
    const score = buckets[name].err.length >= minOrigins ? summarizeErrors(buckets[name].err, buckets[name].act) : null;
    const horizonForecast = fullForecasts[name];
    methods[name] = {
      score,
      horizonForecast,
      dailyRate: horizonForecast !== null && horizon > 0 ? horizonForecast / horizon : null
    };
  }

  // Parsimonious out-of-sample model selection:
  // MA28 & Croston-SBA compete directly (low-variance core); higher-variance methods
  // (seasonal_naive, ses) only replace them when beating MAE by >= 15% on >= 12 origins.
  let bestMethod = 'ma28';
  let bestMae = methods.ma28.score?.mae ?? Infinity;
  const sbaScore = methods.croston_sba.score;
  if (sbaScore && methods.croston_sba.horizonForecast !== null && sbaScore.mae < bestMae - 1e-6) {
    bestMae = sbaScore.mae;
    bestMethod = 'croston_sba';
  }
  const coreMae = bestMae;
  for (const candidate of ['seasonal_naive', 'ses']) {
    const s = methods[candidate].score;
    if (s && s.origins >= 12 && methods[candidate].horizonForecast !== null && s.mae < coreMae * 0.85 && s.mae < bestMae - 1e-6) {
      bestMae = s.mae;
      bestMethod = candidate;
    }
  }

  const chosen = methods[bestMethod];
  const classification = classifyDemandBehavior(history);
  const residualStd = chosen.score?.residualStd ?? (classification.stdDemand * Math.sqrt(horizon));
  const p50 = Math.max(0, chosen.horizonForecast ?? 0);
  const p80 = Math.max(p50, Math.ceil(p50 + normalQuantile(0.80) * residualStd));
  const p95 = Math.max(p80, Math.ceil(p50 + normalQuantile(0.95) * residualStd));

  return {
    horizon,
    days: history.length,
    origins: methods.ma28.score?.origins ?? 0,
    classification,
    methods,
    bestMethod,
    selectedDailyRate: chosen.dailyRate ?? (mean(history.slice(-28))),
    selectedHorizonForecast: p50,
    residualStd,
    intervals: { p50: Math.ceil(p50), p80, p95 },
    periodStability: {
      earlyMae: periodSplit.early.length ? mean(periodSplit.early.map(r => Math.abs(r.ma28Err))) : null,
      lateMae: periodSplit.late.length ? mean(periodSplit.late.map(r => Math.abs(r.ma28Err))) : null
    }
  };
}

// Combines demand forecast uncertainty and supplier lead-time variability:
// sigma_LT = sqrt(sigma_demand_L^2 + (mu_daily * sigma_L)^2)
export function safetyStockWithLeadVariability({
  dailyMean, dailyStd = 0, residualStd = null, leadDays = 7, leadStdDays = 0, serviceLevel = 0.95
}) {
  const z = normalQuantile(serviceLevel);
  const demandStdDuringLead = residualStd !== null && Number.isFinite(residualStd)
    ? residualStd
    : dailyStd * Math.sqrt(Math.max(1, leadDays));
  const leadTimeStdImpact = dailyMean * Math.max(0, leadStdDays);
  const combinedStd = Math.sqrt(demandStdDuringLead ** 2 + leadTimeStdImpact ** 2);
  const safetyStock = Math.ceil(z * combinedStd);
  const meanDuringLead = dailyMean * Math.max(1, leadDays);
  return {
    zScore: Math.round(z * 1000) / 1000,
    serviceLevel,
    demandStdDuringLead: Math.round(demandStdDuringLead),
    leadTimeStdImpact: Math.round(leadTimeStdImpact),
    combinedStd: Math.round(combinedStd),
    safetyStock,
    p50Demand: Math.ceil(meanDuringLead),
    p80Demand: Math.ceil(meanDuringLead + normalQuantile(0.80) * combinedStd),
    p95Demand: Math.ceil(meanDuringLead + normalQuantile(0.95) * combinedStd)
  };
}

export function evaluatePortfolioForecasts(db, { location = 0, horizon = 7, date = new Date() } = {}) {
  const analyzed = analyze(db, location, date);
  const prodMeta = new Map(
    all(db, `SELECT p.id, c.name AS category_name, p.service_level, COALESCE(s.lead_std_days, 0) AS lead_std_days
      FROM products p JOIN categories c ON c.id=p.category LEFT JOIN suppliers s ON s.id=p.supplier`)
      .map(r => [r.id, r])
  );
  const firstByProduct = new Map(
    all(db, `SELECT l.product, MIN(o.at) AS at FROM ledger l JOIN operations o ON o.id=l.operation
      WHERE (?=0 OR l.location=?) GROUP BY l.product`, location, location)
      .map(r => [r.product, r.at?.slice(0, 10) ?? null])
  );

  const skuRows = [];
  const methodKeys = ['naive', 'seasonal_naive', 'ma28', 'croston_sba', 'ses'];
  const aggGroup = () => Object.fromEntries(methodKeys.map(k => [k, { sumMae: 0, sumBias: 0, count: 0 }]));
  const byCategory = new Map();
  const byBehavior = new Map();
  const byVariability = new Map();
  const overall = aggGroup();

  const pushAgg = (bucket, ev) => {
    for (const k of methodKeys) {
      const s = ev.methods[k].score;
      if (!s) continue;
      bucket[k].sumMae += s.mae;
      bucket[k].sumBias += s.bias;
      bucket[k].count++;
    }
  };

  for (const row of analyzed) {
    const first = firstByProduct.get(row.id);
    const history = row.daily.filter(d => first && d.date >= first).map(d => d.quantity);
    const ev = evaluateForecastMethods(history, horizon);
    const meta = prodMeta.get(row.id) ?? { category_name: 'General', service_level: 0.95, lead_std_days: 0 };
    const uncertainty = safetyStockWithLeadVariability({
      dailyMean: ev.selectedDailyRate,
      dailyStd: ev.classification.stdDemand,
      residualStd: ev.origins >= 8 ? ev.residualStd : null,
      leadDays: row.lead,
      leadStdDays: meta.lead_std_days,
      serviceLevel: meta.service_level
    });
    const cv2 = ev.classification.cv2;
    const variabilityTier = cv2 === null ? 'sin_datos' : cv2 < 0.25 ? 'baja' : cv2 < 0.75 ? 'media' : 'alta';

    pushAgg(overall, ev);
    if (!byCategory.has(meta.category_name)) byCategory.set(meta.category_name, aggGroup());
    pushAgg(byCategory.get(meta.category_name), ev);
    if (!byBehavior.has(ev.classification.behavior)) byBehavior.set(ev.classification.behavior, aggGroup());
    pushAgg(byBehavior.get(ev.classification.behavior), ev);
    if (!byVariability.has(variabilityTier)) byVariability.set(variabilityTier, aggGroup());
    pushAgg(byVariability.get(variabilityTier), ev);

    skuRows.push({
      id: row.id,
      sku: row.sku,
      name: row.name,
      unit: row.unit,
      category: meta.category_name,
      lead: row.lead,
      leadStdDays: meta.lead_std_days,
      serviceLevel: meta.service_level,
      variabilityTier,
      ...ev,
      uncertainty
    });
  }

  const finalize = bucket => Object.fromEntries(methodKeys.map(k => [
    k,
    bucket[k].count ? {
      skus: bucket[k].count,
      avgMae: bucket[k].sumMae / bucket[k].count,
      avgBias: bucket[k].sumBias / bucket[k].count
    } : null
  ]));

  return {
    horizon,
    totalSkus: skuRows.length,
    evaluatedSkus: overall.ma28.count,
    overall: finalize(overall),
    byCategory: [...byCategory.entries()].map(([name, b]) => ({ name, metrics: finalize(b) })),
    byBehavior: [...byBehavior.entries()].map(([name, b]) => ({ name, metrics: finalize(b) })),
    byVariability: [...byVariability.entries()].map(([name, b]) => ({ name, metrics: finalize(b) })),
    skus: skuRows
  };
}
