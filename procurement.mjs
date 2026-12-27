import { all, day, offset, one } from './inventory.mjs';

export function applyOrderConstraints(rawQuantity, moq = 0, packMultiple = 1000) {
  if (rawQuantity <= 0) return { quantity: 0, appliedMoq: false, appliedMultiple: false };
  let qty = rawQuantity;
  let appliedMoq = false;
  let appliedMultiple = false;
  if (moq > 0 && qty < moq) {
    qty = moq;
    appliedMoq = true;
  }
  if (packMultiple > 1) {
    const rem = qty % packMultiple;
    if (rem !== 0) {
      qty += packMultiple - rem;
      appliedMultiple = true;
    }
  }
  return { quantity: qty, appliedMoq, appliedMultiple };
}

function isoWeekday(dateObj) {
  const d = dateObj.getUTCDay();
  return d === 0 ? 7 : d; // 1=Mon .. 7=Sun
}

function parseAllowedDays(str) {
  const set = new Set(String(str || '1,2,3,4,5').split(',').map(Number).filter(n => n >= 1 && n <= 7));
  return set.size ? set : new Set([1, 2, 3, 4, 5]);
}

function nextAllowedDate(startDate, allowedSet) {
  for (let shift = 0; shift < 7; shift++) {
    const candidate = offset(startDate, shift);
    if (allowedSet.has(isoWeekday(candidate))) return { date: candidate, shift };
  }
  return { date: startDate, shift: 0 };
}

export function nextSupplyDates(fromDate, leadDays, orderDaysStr = '1,2,3,4,5', deliveryDaysStr = '1,2,3,4,5') {
  const base = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const orderAllowed = parseAllowedDays(orderDaysStr);
  const deliveryAllowed = parseAllowedDays(deliveryDaysStr);
  const ord = nextAllowedDate(base, orderAllowed);
  const rawArrival = offset(ord.date, Math.max(1, leadDays));
  const del = nextAllowedDate(rawArrival, deliveryAllowed);
  return {
    orderDate: day(ord.date),
    expectedDeliveryDate: day(del.date),
    calendarShiftDays: ord.shift + del.shift,
    effectiveLeadDays: Math.max(1, leadDays) + ord.shift + del.shift
  };
}

export function supplierCatalogRows(db, { supplierId = 0, productId = 0 } = {}) {
  return all(db, `SELECT sp.*, s.name AS supplier_name, s.order_days, s.delivery_days,
      p.sku, p.name AS product_name, u.name AS unit
    FROM supplier_products sp
    JOIN suppliers s ON s.id=sp.supplier_id
    JOIN products p ON p.id=sp.product_id
    JOIN units u ON u.id=p.unit
    WHERE (?=0 OR sp.supplier_id=?) AND (?=0 OR sp.product_id=?)
    ORDER BY p.sku, sp.preferred DESC, sp.unit_price ASC`,
    supplierId, supplierId, productId, productId);
}

export function supplierScorecards(db) {
  const suppliers = all(db, 'SELECT * FROM suppliers ORDER BY name');
  const orderStats = new Map(
    all(db, `SELECT o.supplier,
        COUNT(DISTINCT o.id) AS orders_count,
        COUNT(DISTINCT CASE WHEN o.closed=0 AND ol.received<ol.quantity THEN o.id END) AS open_orders,
        COALESCE(SUM(ol.quantity),0) AS total_ordered,
        COALESCE(SUM(ol.received),0) AS total_received,
        COALESCE(SUM(ol.rejected),0) AS total_rejected,
        SUM(CASE WHEN ol.rejected>0 OR (o.closed=1 AND ol.received<ol.quantity) THEN 1 ELSE 0 END) AS discrepancy_lines,
        COALESCE(SUM(CASE WHEN o.closed=0 AND ol.received<ol.quantity
          THEN CAST(((ol.quantity - ol.received) * COALESCE(ol.unit_cost, p.cost) + 999) / 1000 AS INTEGER)
          ELSE 0 END), 0) AS pending_value_cents
      FROM orders o
      JOIN order_lines ol ON ol.order_id=o.id
      JOIN products p ON p.id=ol.product
      GROUP BY o.supplier`).map(r => [r.supplier, r])
  );
  const receiptRows = all(db, `SELECT o.supplier, o.created, o.due, op.at AS received_at
    FROM ledger l
    JOIN operations op ON op.id=l.operation
    JOIN order_lines ol ON ol.id=l.order_line
    JOIN orders o ON o.id=ol.order_id
    WHERE op.action='receive'`);
  const receiptsBySupplier = Map.groupBy(receiptRows, r => r.supplier);
  const skuCounts = new Map(
    all(db, `SELECT supplier_id, COUNT(*) AS n FROM (
        SELECT supplier_id, product_id FROM supplier_products WHERE active=1
        UNION
        SELECT supplier AS supplier_id, id AS product_id FROM products WHERE supplier IS NOT NULL
      ) GROUP BY supplier_id`).map(r => [r.supplier_id, r.n])
  );

  return suppliers.map(sup => {
    const stat = orderStats.get(sup.id) ?? {
      orders_count: 0, open_orders: 0, total_ordered: 0, total_received: 0,
      total_rejected: 0, discrepancy_lines: 0, pending_value_cents: 0
    };
    const recs = receiptsBySupplier.get(sup.id) ?? [];
    let onTime = 0;
    const leadSamples = [];
    for (const r of recs) {
      const recDay = r.received_at.slice(0, 10);
      if (recDay <= r.due) onTime++;
      const days = Math.max(0, (Date.parse(recDay + 'T00:00:00Z') - Date.parse(r.created.slice(0, 10) + 'T00:00:00Z')) / 86400000);
      leadSamples.push(days);
    }
    const avgLead = leadSamples.length ? leadSamples.reduce((a, b) => a + b, 0) / leadSamples.length : null;
    const obsStd = leadSamples.length > 1
      ? Math.sqrt(leadSamples.reduce((s, v) => s + (v - avgLead) ** 2, 0) / (leadSamples.length - 1))
      : null;
    const onTimeRatePct = recs.length ? Math.round((onTime / recs.length) * 1000) / 10 : null;
    const fillRatePct = stat.total_ordered > 0
      ? Math.round((stat.total_received / stat.total_ordered) * 1000) / 10
      : null;
    return {
      ...sup,
      catalogSkuCount: skuCounts.get(sup.id) ?? 0,
      ordersCount: stat.orders_count,
      openOrders: stat.open_orders,
      totalOrdered: stat.total_ordered,
      totalReceived: stat.total_received,
      totalRejected: stat.total_rejected,
      discrepancyLines: stat.discrepancy_lines,
      pendingValueCents: stat.pending_value_cents,
      receiptCount: recs.length,
      onTimeRatePct,
      fillRatePct,
      avgObservedLeadDays: avgLead !== null ? Math.round(avgLead * 10) / 10 : null,
      observedLeadStdDays: obsStd !== null ? Math.round(obsStd * 10) / 10 : null
    };
  });
}

export function compareSuppliersForProduct(db, productId, { dailyDemand = 0, zScore = 1.645, date = new Date() } = {}) {
  const product = one(db, 'SELECT * FROM products WHERE id=?', productId);
  if (!product) return [];
  const scorecards = new Map(supplierScorecards(db).map(s => [s.id, s]));
  const offers = all(db, `SELECT sp.*, s.name AS supplier_name, s.order_days, s.delivery_days, s.payment_terms
    FROM supplier_products sp JOIN suppliers s ON s.id=sp.supplier_id
    WHERE sp.product_id=? AND sp.active=1
    ORDER BY sp.preferred DESC, sp.unit_price ASC`, productId);

  const list = offers.length ? offers : (product.supplier ? (() => {
    const s = scorecards.get(product.supplier);
    if (!s) return [];
    return [{
      supplier_id: s.id, product_id: product.id, supplier_name: s.name, supplier_sku: '',
      unit_price: product.cost, currency: s.currency || 'MXN', moq: 1000, pack_multiple: 1000,
      lead_days: s.lead, lead_std_days: s.lead_std_days ?? 0, preferred: 1,
      order_days: s.order_days, delivery_days: s.delivery_days, payment_terms: s.payment_terms
    }];
  })() : []);

  if (!list.length) return [];
  const minPrice = Math.min(...list.map(o => Math.max(1, o.unit_price)));
  const minLead = Math.min(...list.map(o => Math.max(1, o.lead_days)));

  const scored = list.map(offer => {
    const card = scorecards.get(offer.supplier_id);
    const effectiveLeadStd = Math.max(offer.lead_std_days ?? 0, card?.observedLeadStdDays ?? 0);
    const schedule = nextSupplyDates(date, offer.lead_days, offer.order_days, offer.delivery_days);
    const leadRiskUnits = Math.ceil(zScore * dailyDemand * effectiveLeadStd);
    const priceScore = offer.unit_price > 0 ? Math.min(100, (minPrice / offer.unit_price) * 100) : 100;
    const speedScore = Math.min(100, (minLead / Math.max(1, schedule.effectiveLeadDays)) * 100);
    const reliabilityScore = card?.onTimeRatePct ?? (effectiveLeadStd === 0 ? 90 : Math.max(50, 95 - effectiveLeadStd * 8));
    const compositeScore = Math.round((priceScore * 0.45 + speedScore * 0.25 + reliabilityScore * 0.30) * 10) / 10;
    return {
      supplierId: offer.supplier_id,
      supplierName: offer.supplier_name,
      supplierSku: offer.supplier_sku,
      unitPrice: offer.unit_price,
      currency: offer.currency,
      moq: offer.moq,
      packMultiple: offer.pack_multiple,
      leadDays: offer.lead_days,
      effectiveLeadStdDays: Math.round(effectiveLeadStd * 10) / 10,
      orderDate: schedule.orderDate,
      expectedDeliveryDate: schedule.expectedDeliveryDate,
      effectiveLeadDays: schedule.effectiveLeadDays,
      leadRiskUnits,
      onTimeRatePct: card?.onTimeRatePct ?? null,
      fillRatePct: card?.fillRatePct ?? null,
      receiptCount: card?.receiptCount ?? 0,
      preferred: Boolean(offer.preferred),
      compositeScore
    };
  }).sort((a, b) => b.compositeScore - a.compositeScore || a.unitPrice - b.unitPrice);

  return scored.map((item, idx) => ({ ...item, recommended: idx === 0 }));
}
