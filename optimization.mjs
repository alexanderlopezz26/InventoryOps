import { all, day, offset, one } from './inventory.mjs';
import { analyze } from './reports.mjs';
import { lineCost } from './portfolio.mjs';
import { applyOrderConstraints, compareSuppliersForProduct, nextSupplyDates } from './procurement.mjs';
import { evaluateForecastMethods, normalQuantile, safetyStockWithLeadVariability } from './forecasting.mjs';

const PRIORITY_WEIGHT = { critical: 4, high: 3, normal: 2, low: 1 };

export function optimizeProcurement(db, {
  location = 0,
  budgetCents = null,
  storageCapacity = null,
  policy = 'risk_first',
  serviceLevelOverride = null,
  coverageDays = 14,
  date = new Date()
} = {}) {
  const analyzed = analyze(db, location, date);
  const productsMeta = new Map(
    all(db, `SELECT id, priority, service_level, storage_units, tracking_mode, allocation_policy, shelf_life_days
      FROM products`).map(r => [r.id, r])
  );
  const firstByProduct = new Map(
    all(db, `SELECT l.product, MIN(o.at) AS at FROM ledger l JOIN operations o ON o.id=l.operation
      WHERE (?=0 OR l.location=?) GROUP BY l.product`, location, location)
      .map(r => [r.product, r.at?.slice(0, 10) ?? null])
  );
  const defaultLoc = location > 0
    ? one(db, 'SELECT id FROM locations WHERE id=?', location)?.id ?? null
    : one(db, 'SELECT id FROM locations ORDER BY id LIMIT 1')?.id ?? null;

  const candidates = [];
  for (const row of analyzed) {
    const meta = productsMeta.get(row.id) ?? { priority: 'normal', service_level: 0.95, storage_units: 1.0 };
    const targetService = serviceLevelOverride ?? meta.service_level ?? 0.95;
    const zScore = normalQuantile(targetService);
    const first = firstByProduct.get(row.id);
    const history = row.daily.filter(d => first && d.date >= first).map(d => d.quantity);
    const forecastEval = evaluateForecastMethods(history, row.lead);
    const dailyRate = history.length >= 28 ? forecastEval.selectedDailyRate : row.average;

    const suppliers = compareSuppliersForProduct(db, row.id, { dailyDemand: dailyRate, zScore, date });
    let chosenSupplier = suppliers[0] ?? null;
    if (policy === 'min_cost' && suppliers.length > 1) {
      chosenSupplier = [...suppliers].sort((a, b) => a.unitPrice - b.unitPrice || a.leadDays - b.leadDays)[0];
    } else if (policy === 'service_max' && suppliers.length > 1) {
      chosenSupplier = [...suppliers].sort((a, b) => a.effectiveLeadDays - b.effectiveLeadDays || (b.onTimeRatePct ?? 90) - (a.onTimeRatePct ?? 90))[0];
    }

    const leadDays = chosenSupplier ? chosenSupplier.effectiveLeadDays : row.lead;
    const leadStdDays = chosenSupplier ? chosenSupplier.effectiveLeadStdDays : 0;
    const unitCost = chosenSupplier ? chosenSupplier.unitPrice : row.unitCost;
    const currency = chosenSupplier ? chosenSupplier.currency : 'MXN';
    const moq = chosenSupplier ? chosenSupplier.moq : 0;
    const packMultiple = chosenSupplier ? chosenSupplier.packMultiple : 1000;
    const schedule = chosenSupplier
      ? { orderDate: chosenSupplier.orderDate, expectedDeliveryDate: chosenSupplier.expectedDeliveryDate }
      : nextSupplyDates(date, leadDays);

    const unc = safetyStockWithLeadVariability({
      dailyMean: dailyRate,
      dailyStd: forecastEval.classification.stdDemand,
      residualStd: forecastEval.origins >= 8 ? forecastEval.residualStd : null,
      leadDays,
      leadStdDays,
      serviceLevel: targetService
    });

    const reorderPoint = Math.max(row.minimum, history.length >= 28 ? Math.ceil(dailyRate * leadDays + unc.safetyStock) : 0);
    const targetLevel = Math.max(reorderPoint, history.length >= 28 ? Math.ceil(dailyRate * (leadDays + coverageDays) + unc.safetyStock) : reorderPoint);
    const position = row.stock + row.timely;
    const daysOfCover = dailyRate > 0 ? Math.round((row.stock / dailyRate) * 10) / 10 : null;
    const stockoutRisk = (dailyRate > 0 && row.stock < dailyRate * leadDays) || (row.stock === 0 && reorderPoint > 0);
    const rawNeed = position <= reorderPoint || stockoutRisk ? Math.max(0, targetLevel - position) : 0;
    if (rawNeed <= 0) continue;

    const constrained = applyOrderConstraints(rawNeed, moq, packMultiple);
    const quantity = constrained.quantity;
    const totalCostCents = lineCost(quantity, unitCost);
    const storageUnitsRequired = Math.ceil((quantity * (meta.storage_units || 1.0)));
    const priorityWeight = PRIORITY_WEIGHT[meta.priority] ?? 2;
    const constraintsApplied = [];
    if (constrained.appliedMoq) constraintsApplied.push(`MOQ (${moq / 1000})`);
    if (constrained.appliedMultiple) constraintsApplied.push(`Múltiplo (${packMultiple / 1000})`);
    if (leadStdDays > 0) constraintsApplied.push(`Variabilidad plazo σ=${leadStdDays}d`);
    if (targetService !== 0.95) constraintsApplied.push(`Servicio ${Math.round(targetService * 100)}%`);

    const coverAfter = dailyRate > 0 ? Math.round(((position + quantity) / dailyRate) * 10) / 10 : null;
    const riskResolved = stockoutRisk
      ? `Previene desabasto (${daysOfCover ?? 0}d → ${coverAfter ?? '∞'}d cobertura)`
      : `Repone bajo punto de reorden (${daysOfCover ?? '—'}d → ${coverAfter ?? '∞'}d cobertura)`;

    candidates.push({
      productId: row.id,
      sku: row.sku,
      name: row.name,
      unit: row.unit,
      abc: row.abc,
      priority: meta.priority,
      priorityWeight,
      locationId: defaultLoc,
      supplierId: chosenSupplier?.supplierId ?? row.supplierId ?? null,
      supplierName: chosenSupplier?.supplierName ?? row.supplier ?? 'Sin proveedor',
      alternativesCount: Math.max(0, suppliers.length - 1),
      currency,
      unitCostCents: unitCost,
      rawNeed,
      quantity,
      totalCostCents,
      storageUnitsRequired,
      stock: row.stock,
      timely: row.timely,
      overdue: row.overdue,
      reorderPoint,
      safetyStock: unc.safetyStock,
      dailyRate,
      forecastMethod: forecastEval.bestMethod,
      serviceLevel: targetService,
      leadDays,
      leadStdDays,
      orderDate: schedule.orderDate,
      expectedDeliveryDate: schedule.expectedDeliveryDate,
      stockoutRisk,
      daysOfCover,
      coverAfter,
      riskResolved,
      constraintsApplied
    });
  }

  // Sort candidates according to policy
  const scoreFor = item => {
    const riskBonus = item.stockoutRisk ? 1000 : 0;
    const costVal = Number(item.totalCostCents || 1n);
    if (policy === 'min_cost') return riskBonus * item.priorityWeight - costVal / 10000;
    if (policy === 'service_max') return (riskBonus + item.serviceLevel * 500) * item.priorityWeight / Math.max(1, costVal / 1000);
    if (policy === 'moq_consolidated') return riskBonus + item.priorityWeight * 50 + (item.supplierId ? 10 : 0);
    return riskBonus * item.priorityWeight + item.priorityWeight * 100 - (item.daysOfCover ?? 999);
  };

  candidates.sort((a, b) => scoreFor(b) - scoreFor(a) || a.sku.localeCompare(b.sku));

  const budgetCap = budgetCents !== null ? BigInt(budgetCents) : null;
  const storageCap = storageCapacity !== null ? Number(storageCapacity) : null;

  let selectedIds = new Set();
  if (budgetCap === null && storageCap === null) {
    selectedIds = new Set(candidates.map(c => c.productId));
  } else if (candidates.length <= 14) {
    // Exact branch-and-bound solver respecting both budget and storage capacity simultaneously
    let best = { ids: [], riskScore: -1, count: -1, cost: 0n };
    const better = cur =>
      cur.riskScore > best.riskScore ||
      (cur.riskScore === best.riskScore && (cur.count > best.count ||
        (cur.count === best.count && cur.cost < best.cost)));

    function dfs(idx, curIds, curRisk, curCost, curStorage) {
      const cur = { ids: curIds, riskScore: curRisk, count: curIds.length, cost: curCost };
      if (better(cur)) best = cur;
      for (let i = idx; i < candidates.length; i++) {
        const c = candidates[i];
        const nextCost = curCost + c.totalCostCents;
        const nextStorage = curStorage + c.storageUnitsRequired;
        if (budgetCap !== null && nextCost > budgetCap) continue;
        if (storageCap !== null && nextStorage > storageCap) continue;
        const gain = (c.stockoutRisk ? 10 : 1) * c.priorityWeight;
        dfs(i + 1, [...curIds, c.productId], curRisk + gain, nextCost, nextStorage);
      }
    }
    dfs(0, [], 0, 0n, 0);
    selectedIds = new Set(best.ids);
  } else {
    let usedCost = 0n;
    let usedStorage = 0;
    for (const c of candidates) {
      const okBudget = budgetCap === null || usedCost + c.totalCostCents <= budgetCap;
      const okStorage = storageCap === null || usedStorage + c.storageUnitsRequired <= storageCap;
      if (okBudget && okStorage) {
        selectedIds.add(c.productId);
        usedCost += c.totalCostCents;
        usedStorage += c.storageUnitsRequired;
      }
    }
  }

  let totalCostCents = 0n;
  let totalStorageUnits = 0;
  let risksCovered = 0;
  let totalRisks = 0;

  const recommendations = candidates.map(c => {
    const included = selectedIds.has(c.productId);
    if (c.stockoutRisk) totalRisks++;
    const constraints = [...c.constraintsApplied];
    if (!included) {
      if (budgetCap !== null && totalCostCents + c.totalCostCents > budgetCap) constraints.push('Restringido por presupuesto');
      if (storageCap !== null && totalStorageUnits + c.storageUnitsRequired > storageCap) constraints.push('Restringido por capacidad');
    } else {
      totalCostCents += c.totalCostCents;
      totalStorageUnits += c.storageUnitsRequired;
      if (c.stockoutRisk) risksCovered++;
    }
    return { ...c, included, constraintsApplied: constraints };
  });

  return {
    policy,
    budgetCapCents: budgetCap,
    storageCapUnits: storageCap,
    totalCandidates: candidates.length,
    selectedCount: selectedIds.size,
    totalCostCents,
    remainingBudgetCents: budgetCap !== null ? budgetCap - totalCostCents : null,
    totalStorageUnits,
    risksCovered,
    totalRisks,
    recommendations
  };
}

export function compareProcurementPolicies(db, options = {}) {
  const policies = [
    ['risk_first', 'Prioridad riesgo y criticidad'],
    ['min_cost', 'Menor costo total'],
    ['service_max', 'Máximo nivel de servicio por presupuesto'],
    ['moq_consolidated', 'Consolidación por proveedor y MOQ']
  ];
  return policies.map(([code, label]) => ({
    code,
    label,
    ...optimizeProcurement(db, { ...options, policy: code })
  }));
}

export function listReplenishmentApprovals(db, { status = '' } = {}) {
  return all(db, `SELECT ra.*, p.sku, p.name AS product_name, u.name AS unit,
      COALESCE(s.name, 'Sin proveedor') AS supplier_name,
      w.name || ' / ' || l.name AS place,
      usr.name AS actor_name
    FROM replenishment_approvals ra
    JOIN products p ON p.id=ra.product
    JOIN units u ON u.id=p.unit
    LEFT JOIN suppliers s ON s.id=ra.supplier
    JOIN locations l ON l.id=ra.location
    JOIN warehouses w ON w.id=l.warehouse
    JOIN users usr ON usr.id=ra.actor
    WHERE (?='' OR ra.status=?)
    ORDER BY CASE ra.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'ordered' THEN 2 ELSE 3 END, ra.id DESC
    LIMIT 100`, status, status).map(row => {
    let constraints = [];
    try { constraints = JSON.parse(row.constraints_json || '[]'); } catch {}
    return { ...row, constraints };
  });
}
