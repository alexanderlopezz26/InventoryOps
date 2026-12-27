import { all } from './inventory.mjs';
import { analyze } from './reports.mjs';
import { applyOrderConstraints } from './procurement.mjs';
import { evaluateForecastMethods, safetyStockWithLeadVariability } from './forecasting.mjs';

// Deterministic Mulberry32 PRNG for reproducible synthetic scenarios.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSyntheticDataset({ days = 60, scenarioPreset = 'normal', seed = 2026 }) {
  const rand = mulberry32(seed);
  const archetypes = [
    { sku: 'SIM-FAST', name: 'Consumible alta rotación (sintético)', unitCost: 2500, minimum: 25000, lead: 5, leadStd: 1.0, moq: 10000, packMultiple: 5000, shelfLife: null, baseMean: 6000, kind: 'smooth', opening: 45000 },
    { sku: 'SIM-SEAS', name: 'Producto estacional semanal (sintético)', unitCost: 4200, minimum: 20000, lead: 7, leadStd: 1.5, moq: 10000, packMultiple: 2000, shelfLife: null, baseMean: 4500, kind: 'seasonal', opening: 36000 },
    { sku: 'SIM-INT', name: 'Refacción demanda intermitente (sintético)', unitCost: 11500, minimum: 10000, lead: 10, leadStd: 2.5, moq: 5000, packMultiple: 1000, shelfLife: null, baseMean: 8000, kind: 'intermittent', opening: 18000 },
    { sku: 'SIM-PERI', name: 'Insumo perecedero 25d (sintético)', unitCost: 6800, minimum: 15000, lead: 4, leadStd: 1.2, moq: 5000, packMultiple: 5000, shelfLife: 25, baseMean: 4000, kind: 'perishable', opening: 32000 },
    { sku: 'SIM-LUMP', name: 'Material demanda irregular (sintético)', unitCost: 8400, minimum: 12000, lead: 8, leadStd: 2.0, moq: 6000, packMultiple: 2000, shelfLife: null, baseMean: 5000, kind: 'lumpy', opening: 28000 },
    { sku: 'SIM-DEAD', name: 'Artículo inmovilizado (sintético)', unitCost: 9500, minimum: 5000, lead: 7, leadStd: 0.5, moq: 5000, packMultiple: 1000, shelfLife: null, baseMean: 0, kind: 'immobilized', opening: 14000 }
  ];

  const demandMult = scenarioPreset === 'demand_spike' ? 1.35 : 1.0;
  const leadMult = scenarioPreset === 'supply_disruption' ? 1.6 : 1.0;
  const shelfMult = scenarioPreset === 'expiry_stress' ? 0.65 : 1.0;
  const totalDays = days + 35; // 35 warm-up history days + simulation window

  const items = archetypes.map(a => {
    const series = [];
    for (let t = 0; t < totalDays; t++) {
      let d = 0;
      if (a.kind === 'smooth') {
        d = Math.max(0, Math.round(a.baseMean * (0.75 + rand() * 0.5) * demandMult / 1000) * 1000);
      } else if (a.kind === 'seasonal') {
        const dow = t % 7;
        const factor = (dow === 4 || dow === 5) ? 1.9 : (dow === 0 || dow === 6) ? 0.45 : 0.9;
        d = Math.max(0, Math.round(a.baseMean * factor * (0.8 + rand() * 0.4) * demandMult / 1000) * 1000);
      } else if (a.kind === 'intermittent') {
        d = rand() < 0.25 ? Math.round(a.baseMean * (0.7 + rand() * 0.6) * demandMult / 1000) * 1000 : 0;
      } else if (a.kind === 'perishable') {
        d = Math.max(0, Math.round(a.baseMean * (0.65 + rand() * 0.7) * demandMult / 1000) * 1000);
      } else if (a.kind === 'lumpy') {
        d = rand() < 0.22 ? Math.round(a.baseMean * (0.5 + rand() * 2.4) * demandMult / 1000) * 1000 : 0;
      } else {
        d = 0;
      }
      series.push(d);
    }
    const lead = Math.max(1, Math.round(a.lead * leadMult));
    const leadStd = Math.round(a.leadStd * leadMult * 10) / 10;
    const shelfLife = a.shelfLife ? Math.max(7, Math.round(a.shelfLife * shelfMult)) : null;
    // Pre-generate deterministic actual lead times for each order day so all policies face identical supply noise!
    const actualLeads = Array.from({ length: days + 5 }, () => {
      const noise = (rand() + rand() - 1) * leadStd * 1.4;
      return Math.max(1, Math.round(lead + noise));
    });
    return {
      sku: a.sku,
      name: a.name,
      unitCost: a.unitCost,
      minimum: a.minimum,
      lead,
      leadStd,
      moq: a.moq,
      packMultiple: a.packMultiple,
      shelfLife,
      openingStock: a.opening,
      warmupHistory: series.slice(0, 35),
      demandSeries: series.slice(35, 35 + days),
      actualLeads
    };
  });

  return {
    sourceType: 'synthetic',
    sourceLabel: `Sintética determinista (${scenarioPreset}, semilla ${seed})`,
    days,
    scenarioPreset,
    seed,
    items
  };
}

export function buildSimulationDataset(db, {
  source = 'historical',
  location = 0,
  days = 45,
  scenarioPreset = 'normal',
  seed = 2026,
  date = new Date()
} = {}) {
  const simDays = Math.min(90, Math.max(14, Number(days) || 45));
  if (source === 'synthetic') {
    return generateSyntheticDataset({ days: simDays, scenarioPreset, seed });
  }
  const analyzed = analyze(db, location, date);
  const metaMap = new Map(
    all(db, `SELECT p.id, p.shelf_life_days, COALESCE(s.lead_std_days, 0) AS lead_std_days,
        COALESCE((SELECT moq FROM supplier_products sp WHERE sp.product_id=p.id AND sp.active=1 ORDER BY sp.preferred DESC LIMIT 1), 1000) AS moq,
        COALESCE((SELECT pack_multiple FROM supplier_products sp WHERE sp.product_id=p.id AND sp.active=1 ORDER BY sp.preferred DESC LIMIT 1), 1000) AS pack_multiple
      FROM products p LEFT JOIN suppliers s ON s.id=p.supplier`).map(r => [r.id, r])
  );
  const rand = mulberry32(seed);
  const demandMult = scenarioPreset === 'demand_spike' ? 1.3 : 1.0;
  const leadMult = scenarioPreset === 'supply_disruption' ? 1.5 : 1.0;

  const usable = analyzed.filter(r => r.daily.length >= 20).slice(0, 20);
  if (!usable.length) {
    // Fallback cleanly to synthetic while explicitly reporting that no historical data existed.
    const synth = generateSyntheticDataset({ days: simDays, scenarioPreset, seed });
    synth.sourceLabel = 'Sintética determinista (sin historial suficiente en el libro para replay histórico)';
    return synth;
  }

  const items = usable.map(row => {
    const meta = metaMap.get(row.id) ?? { shelf_life_days: null, lead_std_days: 0, moq: 1000, pack_multiple: 1000 };
    const full = row.daily.map(d => Math.round(d.quantity * demandMult));
    const windowDays = Math.min(simDays, Math.max(14, Math.floor(full.length / 2)));
    const split = full.length - windowDays;
    const warmupHistory = full.slice(0, split);
    const demandSeries = full.slice(split);
    const lead = Math.max(1, Math.round(row.lead * leadMult));
    const leadStd = Math.round((meta.lead_std_days || (scenarioPreset === 'supply_disruption' ? 1.5 : 0.5)) * leadMult * 10) / 10;
    const actualLeads = Array.from({ length: demandSeries.length + 5 }, () => {
      const noise = (rand() + rand() - 1) * leadStd * 1.4;
      return Math.max(1, Math.round(lead + noise));
    });
    const openingStock = Math.max(row.stock, Math.round((row.average || 1000) * (lead + 5)));
    return {
      sku: row.sku,
      name: row.name,
      unitCost: row.unitCost || 1000,
      minimum: row.minimum || 5000,
      lead,
      leadStd,
      moq: meta.moq,
      packMultiple: meta.pack_multiple,
      shelfLife: meta.shelf_life_days || (scenarioPreset === 'expiry_stress' ? 30 : null),
      openingStock,
      warmupHistory,
      demandSeries,
      actualLeads
    };
  });

  return {
    sourceType: 'historical',
    sourceLabel: `Histórica real del libro de movimientos${scenarioPreset !== 'normal' ? ` (estrés: ${scenarioPreset})` : ''}`,
    days: items[0].demandSeries.length,
    scenarioPreset,
    seed,
    items
  };
}

function simulateSingleItem(item, policyCode, { holdingRateAnnualPct = 20, serviceLevelTarget = 0.95 }) {
  const history = [...item.warmupHistory];
  // Represent on-hand inventory as lot cohorts { qty, expiresDay }
  let lots = item.openingStock > 0
    ? [{ qty: item.openingStock, expiresDay: item.shelfLife ? Math.max(5, Math.floor(item.shelfLife * 0.75)) : null }]
    : [];
  const inTransit = []; // { arrivalDay, qty }

  let totalDemand = 0;
  let servedDemand = 0;
  let unmetDemand = 0;
  let stockoutDays = 0;
  let stockoutEvents = 0;
  let inStockout = false;
  let expiredUnits = 0;
  let purchasedUnits = 0;
  let orderCount = 0;
  let sumOnHand = 0;
  let sumInTransit = 0;
  let totalCycles = 0;
  let cyclesWithoutStockout = 0;

  const onHandTotal = () => lots.reduce((s, l) => s + l.qty, 0);
  const inTransitTotal = () => inTransit.reduce((s, o) => s + o.qty, 0);

  const days = item.demandSeries.length;
  for (let t = 0; t < days; t++) {
    // 1. Receive due purchase orders at start of day
    for (let i = inTransit.length - 1; i >= 0; i--) {
      if (inTransit[i].arrivalDay <= t) {
        const rec = inTransit.splice(i, 1)[0];
        lots.push({ qty: rec.qty, expiresDay: item.shelfLife ? t + item.shelfLife : null });
      }
    }

    // 2. Expire lots past shelf life
    if (item.shelfLife) {
      const kept = [];
      for (const lot of lots) {
        if (lot.expiresDay !== null && lot.expiresDay < t) {
          expiredUnits += lot.qty;
        } else if (lot.qty > 0) {
          kept.push(lot);
        }
      }
      lots = kept;
    }

    // 3. Fulfill daily demand (FEFO for inventoryops_fefo, FIFO otherwise)
    const demand = item.demandSeries[t];
    totalDemand += demand;
    if (demand > 0) {
      if (policyCode === 'inventoryops_fefo') {
        lots.sort((a, b) => (a.expiresDay ?? 999999) - (b.expiresDay ?? 999999));
      }
      let remaining = demand;
      for (const lot of lots) {
        if (remaining <= 0) break;
        const take = Math.min(lot.qty, remaining);
        lot.qty -= take;
        remaining -= take;
      }
      lots = lots.filter(l => l.qty > 0);
      servedDemand += (demand - remaining);
      if (remaining > 0) {
        unmetDemand += remaining;
        stockoutDays++;
        if (!inStockout) { stockoutEvents++; inStockout = true; }
      } else {
        inStockout = false;
      }
    } else {
      inStockout = false;
    }

    // Append today's observed demand strictly AFTER serving (no lookahead!)
    history.push(demand);

    // 4. Replenishment decision under selected policy
    const stock = onHandTotal();
    const pending = inTransitTotal();
    const position = stock + pending;
    let orderQty = 0;

    if (policyCode === 'baseline_min') {
      const rop = item.minimum;
      const target = item.minimum * 2;
      if (position <= rop) orderQty = Math.max(0, target - position);
    } else if (policyCode === 'baseline_ma') {
      const recent = history.slice(-28);
      const avg = recent.reduce((s, v) => s + v, 0) / Math.max(1, recent.length);
      const rop = Math.max(item.minimum, Math.ceil(avg * item.lead));
      const target = Math.max(rop, Math.ceil(avg * (item.lead + 14)));
      if (position <= rop) orderQty = Math.max(0, target - position);
    } else {
      // inventoryops_adaptive / inventoryops_fefo
      const ev = evaluateForecastMethods(history.slice(-90), item.lead, { maxOrigins: 16 });
      const dailyRate = ev.selectedDailyRate;
      const unc = safetyStockWithLeadVariability({
        dailyMean: dailyRate,
        dailyStd: ev.classification.stdDemand,
        residualStd: ev.origins >= 8 ? ev.residualStd : null,
        leadDays: item.lead,
        leadStdDays: item.leadStd,
        serviceLevel: serviceLevelTarget
      });
      // For perishable FEFO policy, cap coverage window to <= 65% of remaining shelf life to cut expiry waste!
      const baseCoverage = policyCode === 'inventoryops_fefo' && item.shelfLife
        ? Math.max(3, Math.min(14, Math.floor(item.shelfLife * 0.55) - item.lead))
        : 14;
      const rop = Math.max(item.minimum, Math.ceil(dailyRate * item.lead + unc.safetyStock));
      const target = Math.max(rop, Math.ceil(dailyRate * (item.lead + Math.max(2, baseCoverage)) + unc.safetyStock));
      if (position <= rop) {
        const rawNeed = Math.max(0, target - position);
        orderQty = applyOrderConstraints(rawNeed, item.moq, item.packMultiple).quantity;
      }
    }

    if (orderQty > 0) {
      const actualLead = item.actualLeads[t] ?? item.lead;
      inTransit.push({ arrivalDay: t + actualLead, qty: orderQty });
      purchasedUnits += orderQty;
      orderCount++;
      totalCycles++;
      if (!inStockout) cyclesWithoutStockout++;
    }

    sumOnHand += onHandTotal();
    sumInTransit += inTransitTotal();
  }

  const avgInventoryUnits = Math.round(sumOnHand / days);
  const avgInTransitUnits = Math.round(sumInTransit / days);
  const toCents = qty => Math.ceil((qty * item.unitCost) / 1000);
  const avgInventoryValueCents = toCents(avgInventoryUnits);
  const committedCapitalCents = toCents(avgInventoryUnits + avgInTransitUnits);
  const holdingCostCents = Math.round(avgInventoryValueCents * (holdingRateAnnualPct / 100) * (days / 365));
  const immobilized = totalDemand === 0 && avgInventoryUnits > 0;

  return {
    sku: item.sku,
    name: item.name,
    totalDemand,
    servedDemand,
    unmetDemand,
    unmetDemandValueCents: toCents(unmetDemand),
    stockoutDays,
    stockoutEvents,
    fillRatePct: totalDemand > 0 ? Math.round((servedDemand / totalDemand) * 1000) / 10 : 100,
    cycleServiceLevelPct: totalCycles > 0 ? Math.round((cyclesWithoutStockout / totalCycles) * 1000) / 10 : 100,
    avgInventoryUnits,
    avgInventoryValueCents,
    holdingCostCents,
    purchasedUnits,
    purchaseCostCents: toCents(purchasedUnits),
    orderCount,
    immobilizedUnits: immobilized ? avgInventoryUnits : 0,
    immobilizedValueCents: immobilized ? avgInventoryValueCents : 0,
    expiredUnits,
    expiredValueCents: toCents(expiredUnits),
    committedCapitalCents
  };
}

export function runPolicySimulation(dataset, options = {}) {
  const holdingRateAnnualPct = Number(options.holdingRateAnnualPct ?? 20);
  const serviceLevelTarget = Number(options.serviceLevelTarget ?? 0.95);
  const policyDefs = [
    ['baseline_min', 'Baseline: Mínimo estático'],
    ['baseline_ma', 'Baseline: MA28 plazo fijo'],
    ['inventoryops_adaptive', 'InventoryOps: Adaptativo + σ plazo'],
    ['inventoryops_fefo', 'InventoryOps: Adaptativo + FEFO caducidad']
  ];

  const policies = policyDefs.map(([code, label]) => {
    const skuResults = dataset.items.map(item => simulateSingleItem(item, code, { holdingRateAnnualPct, serviceLevelTarget }));
    const sumField = key => skuResults.reduce((s, r) => s + r[key], 0);
    const totalDemand = sumField('totalDemand');
    const servedDemand = sumField('servedDemand');
    const unmetDemand = sumField('unmetDemand');
    return {
      code,
      label,
      stockoutDays: sumField('stockoutDays'),
      stockoutEvents: sumField('stockoutEvents'),
      fillRatePct: totalDemand > 0 ? Math.round((servedDemand / totalDemand) * 1000) / 10 : 100,
      avgInventoryUnits: sumField('avgInventoryUnits'),
      avgInventoryValueCents: sumField('avgInventoryValueCents'),
      holdingCostCents: sumField('holdingCostCents'),
      purchasedUnits: sumField('purchasedUnits'),
      purchaseCostCents: sumField('purchaseCostCents'),
      orderCount: sumField('orderCount'),
      unmetDemandUnits: unmetDemand,
      unmetDemandValueCents: sumField('unmetDemandValueCents'),
      immobilizedUnits: sumField('immobilizedUnits'),
      immobilizedValueCents: sumField('immobilizedValueCents'),
      expiredUnits: sumField('expiredUnits'),
      expiredValueCents: sumField('expiredValueCents'),
      committedCapitalCents: sumField('committedCapitalCents'),
      skuResults
    };
  });

  const baseline = policies[0];
  const compared = policies.map(p => ({
    ...p,
    deltaFillRatePct: Math.round((p.fillRatePct - baseline.fillRatePct) * 10) / 10,
    deltaStockoutDays: p.stockoutDays - baseline.stockoutDays,
    deltaExpiredValueCents: p.expiredValueCents - baseline.expiredValueCents
  }));

  return {
    sourceType: dataset.sourceType,
    sourceLabel: dataset.sourceLabel,
    days: dataset.days,
    scenarioPreset: dataset.scenarioPreset,
    skuCount: dataset.items.length,
    holdingRateAnnualPct,
    serviceLevelTarget,
    policies: compared
  };
}
