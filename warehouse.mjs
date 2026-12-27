import { all, day, one } from './inventory.mjs';
import { analyze, locationsQuery, lookupProducts } from './reports.mjs';
import { availableLots, expiringLotsReport } from './traceability.mjs';
import { parseBarcode } from './barcode.mjs';

export function warehouseLocationsOverview(db, date = new Date()) {
  const locations = all(db, `${locationsQuery} ORDER BY w.name, l.name`);
  const usageRows = all(db, `SELECT s.location,
      COUNT(DISTINCT CASE WHEN s.balance > 0 THEN s.product END) AS sku_count,
      COALESCE(SUM(s.balance), 0) AS total_units,
      COALESCE(SUM(CAST(ROUND(s.balance * p.storage_units) AS INTEGER)), 0) AS occupied_storage
    FROM stock_current s JOIN products p ON p.id=s.product
    GROUP BY s.location`);
  const usageByLoc = new Map(usageRows.map(r => [r.location, r]));
  const expiring = expiringLotsReport(db, { daysAhead: 30, date });
  const expByLoc = new Map();
  for (const row of expiring) {
    expByLoc.set(row.location, (expByLoc.get(row.location) ?? 0) + 1);
  }
  return locations.map(loc => {
    const usage = usageByLoc.get(loc.id) ?? { sku_count: 0, total_units: 0, occupied_storage: 0 };
    const utilizationPct = loc.capacity && loc.capacity > 0
      ? Math.round((usage.occupied_storage / loc.capacity) * 1000) / 10
      : null;
    const positionCode = [loc.zone, loc.aisle, loc.rack, loc.position].filter(Boolean).join('-') || '—';
    return {
      ...loc,
      positionCode,
      skuCount: usage.sku_count,
      totalUnits: usage.total_units,
      occupiedStorage: usage.occupied_storage,
      utilizationPct,
      expiringLots: expByLoc.get(loc.id) ?? 0
    };
  });
}

export function cycleCountPolicies(db) {
  return all(db, 'SELECT * FROM cycle_count_policies ORDER BY active DESC, frequency_days ASC, name ASC');
}

export function cycleCountDueList(db, date = new Date()) {
  const policies = all(db, 'SELECT * FROM cycle_count_policies WHERE active=1 ORDER BY frequency_days ASC');
  if (!policies.length) return [];
  const today = day(date);
  const todayMs = Date.parse(today + 'T00:00:00Z');
  const analyzed = analyze(db, 0, date);
  const abcByProduct = new Map(analyzed.map(r => [r.id, r.abc]));
  const stockEntries = all(db, `SELECT s.product, s.location, s.balance, p.sku, p.name AS product_name,
      p.category, c.name AS category_name, w.name || ' / ' || l.name AS place
    FROM stock_current s
    JOIN products p ON p.id=s.product
    JOIN categories c ON c.id=p.category
    JOIN locations l ON l.id=s.location
    JOIN warehouses w ON w.id=l.warehouse
    WHERE s.balance > 0`);
  const lastCounts = new Map(
    all(db, `SELECT l.product, l.location, MAX(o.at) AS last_count
      FROM ledger l JOIN operations o ON o.id=l.operation
      WHERE o.action='count'
      GROUP BY l.product, l.location`).map(r => [`${r.product}:${r.location}`, r.last_count])
  );

  const dueMap = new Map();
  for (const policy of policies) {
    for (const entry of stockEntries) {
      const abc = abcByProduct.get(entry.product) ?? '—';
      const matches = policy.scope_type === 'all'
        || (policy.scope_type === 'abc' && abc === policy.scope_value.toUpperCase())
        || (policy.scope_type === 'category' && (String(entry.category) === policy.scope_value || entry.category_name.toLocaleLowerCase('es') === policy.scope_value.toLocaleLowerCase('es')))
        || (policy.scope_type === 'location' && (String(entry.location) === policy.scope_value || entry.place.toLocaleLowerCase('es').includes(policy.scope_value.toLocaleLowerCase('es'))));
      if (!matches) continue;
      const key = `${entry.product}:${entry.location}`;
      const lastAt = lastCounts.get(key) ?? null;
      const daysSince = lastAt ? Math.floor((todayMs - Date.parse(lastAt.slice(0, 10) + 'T00:00:00Z')) / 86400000) : null;
      const overdueDays = daysSince === null ? policy.frequency_days : daysSince - policy.frequency_days;
      if (overdueDays < -3) continue; // Only surface due soon (within 3 days) or overdue
      const prev = dueMap.get(key);
      if (!prev || overdueDays > prev.overdueDays) {
        dueMap.set(key, {
          ...entry,
          abc,
          policyId: policy.id,
          policyName: policy.name,
          frequencyDays: policy.frequency_days,
          lastCountAt: lastAt,
          daysSinceCount: daysSince,
          overdueDays,
          overdue: overdueDays >= 0
        });
      }
    }
  }
  return [...dueMap.values()].sort((a, b) => b.overdueDays - a.overdueDays || a.sku.localeCompare(b.sku));
}

export function pickOrdersList(db, { status = '', location = 0 } = {}) {
  return all(db, `SELECT po.*, w.name || ' / ' || l.name AS place,
      (SELECT COUNT(*) FROM pick_lines pl WHERE pl.pick_order_id=po.id) AS line_count,
      (SELECT COALESCE(SUM(pl.quantity),0) FROM pick_lines pl WHERE pl.pick_order_id=po.id) AS total_qty,
      (SELECT COALESCE(SUM(pl.picked),0) FROM pick_lines pl WHERE pl.pick_order_id=po.id) AS picked_qty
    FROM pick_orders po
    JOIN locations l ON l.id=po.location
    JOIN warehouses w ON w.id=l.warehouse
    WHERE (?='' OR po.status=?) AND (?=0 OR po.location=?)
    ORDER BY CASE po.status WHEN 'open' THEN 0 WHEN 'picking' THEN 1 WHEN 'packed' THEN 2 ELSE 3 END, po.id DESC
    LIMIT 100`, status, status, location, location);
}

export function pickOrderDetail(db, pickOrderId, date = new Date()) {
  const order = one(db, `SELECT po.*, w.name || ' / ' || l.name AS place
    FROM pick_orders po JOIN locations l ON l.id=po.location JOIN warehouses w ON w.id=l.warehouse
    WHERE po.id=?`, pickOrderId);
  if (!order) return null;
  const today = day(date);
  const lines = all(db, `SELECT pl.*, p.sku, p.name AS product_name, p.tracking_mode, p.allocation_policy, u.name AS unit,
      COALESCE(sc.balance, 0) AS available_stock, lt.lot_code AS selected_lot_code
    FROM pick_lines pl
    JOIN products p ON p.id=pl.product
    JOIN units u ON u.id=p.unit
    LEFT JOIN stock_current sc ON sc.product=pl.product AND sc.location=?
    LEFT JOIN lots lt ON lt.id=pl.lot_id
    WHERE pl.pick_order_id=? ORDER BY pl.id`, order.location, order.id);
  const enriched = lines.map(line => {
    const lots = availableLots(db, line.product, order.location, line.allocation_policy || 'FIFO', { today });
    return { ...line, suggestedLots: lots.slice(0, 4) };
  });
  return { order, lines: enriched };
}

export function resolveScannedBarcode(db, rawInput, location = 0, limit = 10) {
  const parsed = parseBarcode(rawInput);
  for (const candidate of parsed.lookupCandidates) {
    const found = lookupProducts(db, candidate, location, limit);
    if (found.exact && found.data.length) {
      return { parsed, exact: true, data: found.data };
    }
  }
  const fallbackQuery = parsed.gtin || parsed.raw;
  const fallback = lookupProducts(db, fallbackQuery, location, limit);
  return { parsed, exact: fallback.exact, data: fallback.data };
}
