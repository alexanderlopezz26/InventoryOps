import { all, day, decimal, displayQty, one } from './inventory.mjs';
import { analyze, locationsQuery } from './reports.mjs';
import { BARCODE_DISCLAIMER } from './barcode.mjs';
import {
  e, quantity, number, date, hidden, field, select, choice, textArea,
  button, badge, link, panel, table
} from './ui.mjs';
import { expiringLotsReport, lotStockRows, productTraceability, serialRows } from './traceability.mjs';
import { cycleCountDueList, cycleCountPolicies, pickOrderDetail, pickOrdersList, warehouseLocationsOverview } from './warehouse.mjs';
import { compareSuppliersForProduct, supplierCatalogRows, supplierScorecards } from './procurement.mjs';
import { evaluatePortfolioForecasts } from './forecasting.mjs';
import { compareProcurementPolicies, listReplenishmentApprovals, optimizeProcurement } from './optimization.mjs';
import { buildSimulationDataset, runPolicySimulation } from './simulator.mjs';
import { CONNECTOR_TYPES } from './integrations.mjs';

const moneyBig = cents => {
  const val = BigInt(cents ?? 0);
  const sign = val < 0n ? '-' : '';
  const abs = val < 0n ? -val : val;
  return `${sign}${number(abs / 100n)}.${String(abs % 100n).padStart(2, '0')}`;
};
const moneyNum = cents => moneyBig(Math.round(Number(cents ?? 0)));

const priorityBadge = p => ({
  critical: badge('Crítica', 'danger'),
  high: badge('Alta', 'warn'),
  normal: badge('Normal', 'neutral'),
  low: badge('Baja', 'neutral')
}[p] ?? badge(e(p), 'neutral'));

const behaviorBadge = b => ({
  smooth: badge('Estable', 'good'),
  erratic: badge('Errática', 'warn'),
  intermittent: badge('Intermitente', 'neutral'),
  lumpy: badge('Irregular', 'danger'),
  inactive: badge('Inactiva', 'neutral')
}[b] ?? badge(e(b), 'neutral'));

const methodLabel = m => ({
  naive: 'Naive',
  seasonal_naive: 'Seasonal Naive (7d)',
  ma28: 'MA28',
  croston_sba: 'Croston-SBA',
  ses: 'SES (α=0.2)'
}[m] ?? e(m));

export function alertsCenterPage(db, q, editor) {
  const loc = Number(q.get('location')) || 0;
  const analyzed = analyze(db, loc);
  const stockAlerts = analyzed.filter(r => r.risk || r.low).sort((a, b) => Number(b.risk) - Number(a.risk) || a.stock - b.stock);
  const today = day();
  const overdueOrders = all(db, `SELECT o.*, s.name AS supplier_name, p.place,
      (SELECT SUM(l.quantity - l.received) FROM order_lines l WHERE l.order_id=o.id) AS pending_qty
    FROM orders o JOIN suppliers s ON s.id=o.supplier JOIN (${locationsQuery}) p ON p.id=o.location
    WHERE o.closed=0 AND o.due < ? AND EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND l.received<l.quantity)
      AND (?=0 OR o.location=?)
    ORDER BY o.due ASC`, today, loc, loc);
  const expiring = expiringLotsReport(db, { daysAhead: 30, location: loc });
  const dueCounts = cycleCountDueList(db).filter(d => d.overdue && (!loc || d.location === loc));
  const pendingApprovals = listReplenishmentApprovals(db, { status: 'pending' });

  const totalAlerts = stockAlerts.length + overdueOrders.length + expiring.length + dueCounts.length + pendingApprovals.length;

  const statsStrip = `<div class="stats">
    <div class="stat"><div class="stat-top"><span class="stat-label">Riesgo / stock bajo</span></div><strong class="num">${stockAlerts.length}</strong></div>
    <div class="stat"><div class="stat-top"><span class="stat-label">Órdenes vencidas</span></div><strong class="num">${overdueOrders.length}</strong></div>
    <div class="stat"><div class="stat-top"><span class="stat-label">Lotes por vencer / vencidos</span></div><strong class="num">${expiring.length}</strong></div>
    <div class="stat"><div class="stat-top"><span class="stat-label">Conteos y aprobaciones</span></div><strong class="num">${dueCounts.length + pendingApprovals.length}</strong></div>
  </div>`;

  if (totalAlerts === 0) {
    return statsStrip + panel('Sin alertas operativas activas',
      `<div class="empty-cta"><p>Todas las existencias, órdenes abiertas, lotes FEFO y conteos cíclicos están al día.</p>
      <div class="inline">${link('/reposicion?coverage=30', 'Revisar reposición (30 días)', 'secondary')}${link('/simulacion?source=synthetic&preset=demand_spike', 'Simular pico de demanda', 'secondary')}</div></div>`);
  }

  let html = statsStrip;
  html += panel('Riesgo de desabasto y existencias bajas',
    table(['SKU', 'Señal', 'Saldo actual', 'Punto reorden', 'Sugerido', 'Acción rápida'],
      stockAlerts.slice(0, 20).map(r => [
        `<strong>${e(r.sku)}</strong><small>${e(r.name)}</small>`,
        r.risk ? badge('Riesgo crítico', 'danger') : badge('Stock bajo', 'warn'),
        `<span class="num">${quantity(r.stock)} ${e(r.unit)}</span>`,
        `<span class="num">${quantity(r.reorder)}</span>`,
        `<strong class="num">${quantity(r.suggestion)}</strong>`,
        `<div class="inline">${link('/reposicion', 'Ir a reposición', 'secondary')}${link(`/planificacion?product=${r.id}`, 'Simular', 'text-link')}</div>`
      ]), 'Sin alertas de existencias bajas.'));

  if (overdueOrders.length) {
    html += panel('Órdenes de compra vencidas',
      table(['Orden', 'Proveedor', 'Destino', 'Fecha esperada', 'Pendiente', 'Acción'],
        overdueOrders.map(o => [
          `<strong>OC-${o.id}</strong>`, e(o.supplier_name), e(o.place),
          badge(e(o.due), 'danger'), `<span class="num">${quantity(o.pending_qty)}</span>`,
          link(`/compras?orden=${o.id}#orden`, 'Recibir o cerrar', 'secondary')
        ])));
  }

  if (expiring.length) {
    html += panel('Lotes vencidos y próximos a vencer (≤ 30 días)',
      table(['SKU', 'Lote', 'Ubicación', 'Vencimiento', 'Estado', 'Saldo', 'Acción'],
        expiring.map(r => [
          `<strong>${e(r.sku)}</strong><small>${e(r.product_name)}</small>`,
          `<code>${e(r.lot_code)}</code>`, e(r.place), `<span class="num">${e(r.expiry_date)}</span>`,
          r.expired ? badge(`Vencido (${Math.abs(r.daysLeft)}d)`, 'danger') : badge(`Vence en ${r.daysLeft}d`, 'warn'),
          `<span class="num">${quantity(r.balance)} ${e(r.unit)}</span>`,
          editor
            ? link(`/movimientos?kind=${r.expired ? 'adjust_out' : 'out'}&product=${r.product}&location=${r.location}&lot=${encodeURIComponent(r.lot_code)}`, r.expired ? 'Registrar baja' : 'Despachar FEFO', 'secondary')
            : link(`/existencias?trazabilidad=${r.product}#trazabilidad`, 'Ver cadena', 'text-link')
        ])));
  }

  if (dueCounts.length) {
    html += panel('Conteos cíclicos vencidos',
      table(['SKU', 'Ubicación', 'ABC', 'Política', 'Atraso', 'Acción'],
        dueCounts.slice(0, 20).map(d => [
          `<strong>${e(d.sku)}</strong><small>${e(d.product_name)}</small>`,
          e(d.place), badge(e(d.abc), 'neutral'), e(d.policyName),
          badge(`+${d.overdueDays} d`, 'danger'),
          link(`/conteos?product=${d.product}&location=${d.location}`, 'Contar ahora', 'secondary')
        ])));
  }

  if (pendingApprovals.length) {
    html += panel('Propuestas de reposición pendientes de autorización',
      table(['Propuesta', 'SKU', 'Proveedor', 'Cantidad', 'Fecha esperada', 'Acción'],
        pendingApprovals.map(a => [
          `#${a.id}`, `<strong>${e(a.sku)}</strong><small>${e(a.reason)}</small>`,
          e(a.supplier_name), `<span class="num">${quantity(a.quantity)} ${e(a.unit)}</span>`,
          `<span class="num">${e(a.due_date)}</span>`,
          link('/reposicion', 'Revisar y autorizar', 'primary')
        ])));
  }

  return html;
}

export function traceabilityPanels(db, q) {
  const loc = Number(q.get('location')) || 0;
  const search = q.get('q') ?? '';
  const lots = lotStockRows(db, { location: loc, search });
  const expiring = expiringLotsReport(db, { daysAhead: 30, location: loc });
  const serials = serialRows(db, { location: loc, search });

  let html = '';
  if (expiring.length) {
    html += panel('Alertas de vencimiento (próximos 30 días y vencidos)',
      table(['SKU', 'Lote', 'Ubicación', 'Vencimiento', 'Estado', 'Saldo', 'Valor'],
        expiring.map(r => [
          `<strong>${e(r.sku)}</strong><small>${e(r.product_name)}</small>`,
          e(r.lot_code), e(r.place), `<span class="num">${e(r.expiry_date)}</span>`,
          r.expired ? badge(`Vencido (${Math.abs(r.daysLeft)}d)`, 'danger') : badge(`Vence en ${r.daysLeft}d`, 'warn'),
          `<span class="num">${quantity(r.balance)} ${e(r.unit)}</span>`,
          `<span class="num">${moneyNum(r.valueCents)}</span>`
        ])),
      badge(`${expiring.filter(r => r.expired).length} vencidos · ${expiring.filter(r => !r.expired).length} próximos`, 'warn'));
  }

  html += panel('Existencias por lote (FEFO / FIFO)',
    table(['SKU', 'Lote', 'Política', 'Ubicación', 'Fabricación', 'Vencimiento', 'Saldo', 'Trazabilidad'],
      lots.map(r => [
        `<strong>${e(r.sku)}</strong><small>${e(r.product_name)}</small>`,
        e(r.lot_code), badge(e(r.allocation_policy || 'FIFO'), r.allocation_policy === 'FEFO' ? 'good' : 'neutral'),
        e(r.place), `<span class="num">${e(r.mfg_date || '—')}</span>`, `<span class="num">${e(r.expiry_date || '—')}</span>`,
        `<span class="num">${quantity(r.balance)} ${e(r.unit)}</span>`,
        link(`/existencias?trazabilidad=${r.product}#trazabilidad`, 'Ver cadena', 'text-link')
      ]),
      'No hay lotes activos registrados. Registra entradas con código de lote en Movimientos o Compras.'));

  html += panel('Números de serie trazables',
    table(['SKU', 'Serie', 'Lote', 'Ubicación', 'Estado', 'Vencimiento', 'Detalle'],
      serials.map(r => [
        `<strong>${e(r.sku)}</strong><small>${e(r.product_name)}</small>`,
        `<code>${e(r.serial_code)}</code>`, e(r.lot_code || '—'), e(r.place),
        r.status === 'in_stock' ? badge('En almacén', 'good') : badge(e(r.status), 'neutral'),
        `<span class="num">${e(r.expiry_date || '—')}</span>`,
        link(`/existencias?trazabilidad=${r.product}#trazabilidad`, 'Historial', 'text-link')
      ]),
      'No hay números de serie registrados.'));

  const traceProductId = Number(q.get('trazabilidad'));
  if (traceProductId > 0) {
    const prod = one(db, 'SELECT id,sku,name,tracking_mode,allocation_policy FROM products WHERE id=?', traceProductId);
    if (prod) {
      const tr = productTraceability(db, traceProductId, loc);
      html += `<div id="trazabilidad">${panel(`Cadena de trazabilidad — ${e(prod.sku)}`,
        `<div class="meta-strip note"><strong>${e(prod.name)}</strong>${badge('Modo: ' + e(prod.tracking_mode), 'neutral')}${badge('Política: ' + e(prod.allocation_policy), 'good')}</div>` +
        `<h3>Movimientos por lote</h3>` +
        table(['Fecha UTC', 'Operación', 'Lote', 'Ubicación', 'Cambio', 'Saldo lote', 'Responsable / nota'],
          tr.lotHistory.map(r => [
            `<span class="num">${date(r.at)}</span>`, `#${r.operation} (${e(r.action)})`, e(r.lot_code), e(r.place),
            `<span class="num ${r.delta > 0 ? 'delta-pos' : 'delta-neg'}">${r.delta > 0 ? '+' : ''}${quantity(r.delta)}</span>`,
            `<span class="num">${quantity(r.balance)}</span>`, `${e(r.actor)}<small>${e(r.note)}</small>`
          ]), 'Sin movimientos de lote para este producto.') +
        (tr.serialHistory.length ? `<h3>Eventos de series</h3>` +
          table(['Fecha UTC', 'Serie', 'Acción', 'Origen', 'Destino', 'Estado', 'Nota'],
            tr.serialHistory.map(r => [
              `<span class="num">${date(r.at)}</span>`, `<code>${e(r.serial_code)}</code>`, e(r.action),
              e(r.from_place), e(r.to_place), badge(e(r.status), r.status === 'in_stock' ? 'good' : 'neutral'), e(r.note)
            ])) : ''),
        link('/existencias', 'Cerrar detalle', 'text-link'))}</div>`;
    }
  }
  return html;
}

export function cycleCountPoliciesPanel(db, q, locations, admin, form, draftPolicy = {}) {
  const policies = cycleCountPolicies(db);
  const due = cycleCountDueList(db);
  const categories = all(db, 'SELECT id,name FROM categories ORDER BY name');

  let html = panel('Conteos cíclicos pendientes y vencidos',
    table(['SKU', 'Ubicación', 'ABC', 'Política', 'Último conteo', 'Estado', 'Acción'],
      due.slice(0, 30).map(r => [
        `<strong>${e(r.sku)}</strong><small>${e(r.product_name)}</small>`,
        e(r.place), badge(e(r.abc), 'neutral'), `${e(r.policyName)}<small>Cada ${r.frequencyDays} d</small>`,
        r.lastCountAt ? `<span class="num">${date(r.lastCountAt)} (${r.daysSinceCount}d)</span>` : 'Sin conteo previo',
        r.overdue ? badge(`Vencido (+${r.overdueDays}d)`, 'danger') : badge(`Próximo (${Math.abs(r.overdueDays)}d)`, 'warn'),
        link(`/conteos?product=${r.product}&location=${r.location}`, 'Contar ahora', 'secondary')
      ]),
      'Todos los productos activos cumplen las políticas de conteo cíclico vigentes.'),
    badge(`${due.filter(d => d.overdue).length} vencidos`, due.some(d => d.overdue) ? 'danger' : 'good'));

  const policyTable = table(['Política', 'Alcance', 'Valor', 'Frecuencia', 'Estado'],
    policies.map(p => [
      e(p.name), e(p.scope_type.toUpperCase()), e(p.scope_value || 'Todos'),
      `<span class="num">${p.frequency_days} días</span>`,
      p.active ? badge('Activa', 'good') : badge('Inactiva', 'neutral')
    ]), 'Sin políticas de conteo cíclico configuradas.');

  const adminForm = admin ? `<details ${draftPolicy.name ? 'open' : ''}><summary>Configurar política de conteo cíclico</summary>` +
    form('cycle-policy',
      field('Nombre de política', 'name', draftPolicy.name, 'required maxlength="100"') +
      select('Alcance', 'scope_type', [['all', 'Todo el inventario'], ['abc', 'Clase ABC (A/B/C)'], ['category', 'Categoría'], ['location', 'Ubicación']], draftPolicy.scope_type ?? 'abc') +
      field('Valor de alcance (A/B/C, categoría o ubicación)', 'scope_value', draftPolicy.scope_value ?? 'A', 'maxlength="64"') +
      field('Frecuencia (días)', 'frequency_days', draftPolicy.frequency_days ?? '14', 'required type="number" min="1" max="365"') +
      `<p class="muted note wide">Categorías disponibles: ${e(categories.map(c => c.name).join(', ') || '—')}</p>`,
      'Guardar política') + `</details>` : '';

  html += panel('Políticas de conteo cíclico', policyTable + adminForm);
  return html;
}

export function replenishmentInboxPage(db, q, locations, editor, form) {
  const loc = Number(q.get('location')) || 0;
  const policy = ['risk_first', 'min_cost', 'service_max', 'moq_consolidated'].includes(q.get('policy')) ? q.get('policy') : 'risk_first';
  const budgetStr = q.get('budget') ?? '';
  let budgetCents = null;
  if (budgetStr.trim()) {
    try { budgetCents = decimal(budgetStr, 'Presupuesto', 2, true); } catch {}
  }
  const capStr = q.get('capacity') ?? '';
  let storageCapacity = null;
  if (capStr.trim()) {
    try { storageCapacity = decimal(capStr, 'Capacidad de almacenamiento', 3, true); } catch {}
  }
  const serviceLevelOverride = q.get('service') ? Number(q.get('service')) : null;
  const coverageDays = Math.min(60, Math.max(1, Number(q.get('coverage')) || 14));

  const opts = { location: loc, budgetCents, storageCapacity, policy, serviceLevelOverride, coverageDays };
  const result = optimizeProcurement(db, opts);
  const policyComparison = compareProcurementPolicies(db, { location: loc, budgetCents, storageCapacity, serviceLevelOverride, coverageDays });
  const approvals = listReplenishmentApprovals(db);

  const policyChoices = [
    ['risk_first', 'Prioridad riesgo y criticidad'],
    ['min_cost', 'Menor costo total'],
    ['service_max', 'Máximo nivel de servicio por presupuesto'],
    ['moq_consolidated', 'Consolidación por proveedor y MOQ']
  ];
  const serviceChoices = [['', 'Por producto (predeterminado)'], ['0.90', '90%'], ['0.95', '95%'], ['0.98', '98%'], ['0.99', '99%']];

  const filters = panel('Parámetros de optimización de compras',
    `<form class="form-grid" method="get" action="/reposicion">
      ${select('Ubicación', 'location', [[0, 'Todas las ubicaciones'], ...locations], String(loc))}
      ${select('Política de abastecimiento', 'policy', policyChoices, policy)}
      ${field('Presupuesto máximo (opcional)', 'budget', budgetStr, 'inputmode="decimal" placeholder="Sin límite" maxlength="12"')}
      ${field('Capacidad almacenamiento (opcional)', 'capacity', capStr, 'inputmode="decimal" placeholder="Sin límite" maxlength="12"')}
      ${select('Nivel de servicio deseado', 'service', serviceChoices, q.get('service') ?? '', true)}
      ${field('Cobertura tras entrega (días)', 'coverage', String(coverageDays), 'type="number" min="1" max="60"')}
      <div class="form-actions inline">${button('Recalcular recomendaciones')}${link('/reposicion', 'Restablecer', 'text-link')}</div>
    </form>
    <p class="muted note">Las recomendaciones nunca generan órdenes ni envían compras automáticamente. Revisa cada propuesta y autorízala explícitamente en la bandeja inferior.</p>`,
    link('/planificacion?modo=conjunta', 'Comparar escenarios A/B', 'text-link'));

  const statsStrip = `<div class="stats">
    <div class="stat"><div class="stat-top"><span class="stat-label">Propuestas seleccionadas</span></div><strong class="num">${result.selectedCount} / ${result.totalCandidates}</strong></div>
    <div class="stat"><div class="stat-top"><span class="stat-label">Riesgos cubiertos</span></div><strong class="num">${result.risksCovered} / ${result.totalRisks}</strong></div>
    <div class="stat"><div class="stat-top"><span class="stat-label">Costo total estimado</span></div><strong class="num">${moneyBig(result.totalCostCents)}</strong></div>
    <div class="stat"><div class="stat-top"><span class="stat-label">Capacidad requerida</span></div><strong class="num">${quantity(result.totalStorageUnits)} u.</strong></div>
  </div>`;

  const comparisonPanel = panel('Comparación de políticas de abastecimiento',
    table(['Política', 'SKUs incluidos', 'Riesgos cubiertos', 'Costo total', 'Presupuesto libre', 'Almacenamiento'],
      policyComparison.map(p => [
        p.code === policy ? `<strong>${e(p.label)}</strong> ${badge('Activa', 'good')}` : link(`/reposicion?location=${loc}&policy=${p.code}&budget=${encodeURIComponent(budgetStr)}&capacity=${encodeURIComponent(capStr)}&coverage=${coverageDays}`, e(p.label), 'text-link'),
        `<span class="num">${p.selectedCount} / ${p.totalCandidates}</span>`,
        `<span class="num">${p.risksCovered} / ${p.totalRisks}</span>`,
        `<span class="num">${moneyBig(p.totalCostCents)}</span>`,
        p.remainingBudgetCents !== null ? `<span class="num">${moneyBig(p.remainingBudgetCents)}</span>` : 'Sin tope',
        `<span class="num">${quantity(p.totalStorageUnits)}</span>`
      ])));

  const recTable = panel('Recomendaciones explicables de compra',
    table(['SKU / Prioridad', 'Cuánto comprar', 'A quién', 'Cuándo', 'Costo estimado', 'Riesgo resuelto', 'Restricciones', 'Acción'],
      result.recommendations.map(rec => [
        `<strong>${e(rec.sku)}</strong><small>${e(rec.name)}</small><div class="meta-row">${priorityBadge(rec.priority)}${rec.included ? badge('Incluida', 'good') : badge('Diferida', 'warn')}</div>`,
        `<strong class="num">${quantity(rec.quantity)}</strong> <small>${e(rec.unit)}</small><small>Necesidad: ${quantity(rec.rawNeed)}</small>`,
        `${e(rec.supplierName)}${rec.alternativesCount > 0 ? `<small>${link(`/proveedores?comparar=${rec.productId}#comparar`, `+${rec.alternativesCount} alternativa(s)`, 'text-link')}</small>` : ''}`,
        `<span class="num">Pedir: ${e(rec.orderDate)}</span><small>Llega: ${e(rec.expectedDeliveryDate)} (${rec.leadDays}d)</small>`,
        `<span class="num">${moneyBig(rec.totalCostCents)}</span><small>${e(rec.currency)}</small>`,
        `${e(rec.riskResolved)}<small>Método: ${methodLabel(rec.forecastMethod)}</small>`,
        rec.constraintsApplied.length ? rec.constraintsApplied.map(c => badge(e(c), 'neutral')).join(' ') : '<span class="muted">Sin restricciones</span>',
        editor && rec.locationId ? form('approval-create',
          hidden('product', rec.productId) +
          hidden('supplier', rec.supplierId ?? '') +
          hidden('location', rec.locationId) +
          hidden('quantity', displayQty(rec.quantity)) +
          hidden('unit_cost', (rec.unitCostCents / 100).toFixed(2)) +
          hidden('currency', rec.currency) +
          hidden('order_date', rec.orderDate) +
          hidden('due_date', rec.expectedDeliveryDate) +
          hidden('reason', rec.riskResolved) +
          hidden('constraints_json', JSON.stringify(rec.constraintsApplied)) +
          hidden('policy', policy),
          'Enviar a bandeja') : '—'
      ]),
      'No hay productos que requieran reposición bajo los parámetros actuales.') +
    (!result.recommendations.length ? `<div class="empty-cta"><p class="muted">Con la cobertura actual (${coverageDays} días) todo el catálogo supera su punto de reorden.</p><div class="inline">${link(`/reposicion?location=${loc}&policy=${policy}&coverage=30`, 'Evaluar con cobertura de 30 días', 'secondary')}${link('/simulacion?source=synthetic&preset=demand_spike', 'Simular pico de demanda', 'text-link')}</div></div>` : ''));

  const approvalStatusBadge = st => ({
    pending: badge('Pendiente revisión', 'warn'),
    approved: badge('Aprobada', 'good'),
    ordered: badge('OC generada', 'good'),
    rejected: badge('Rechazada', 'neutral')
  }[st] ?? badge(e(st), 'neutral'));

  const inboxPanel = panel('Bandeja de aprobación y autorización de compras',
    table(['Propuesta', 'SKU', 'Proveedor / Destino', 'Cantidad y costo', 'Fechas', 'Estado', 'Decisión explícita'],
      approvals.map(a => [
        `#${a.id}<small>${e(a.actor_name)}</small>`,
        `<strong>${e(a.sku)}</strong><small>${e(a.reason)}</small>`,
        `${e(a.supplier_name)}<small>${e(a.place)}</small>`,
        `<span class="num">${quantity(a.quantity)} ${e(a.unit)}</span><small>${moneyNum(Math.ceil((a.quantity * a.unit_cost) / 1000))} ${e(a.currency)}</small>`,
        `<span class="num">Pedir ${e(a.order_date)}</span><small>Llega ${e(a.due_date)}</small>`,
        `${approvalStatusBadge(a.status)}${a.order_id ? `<small>${link(`/compras?orden=${a.order_id}#orden`, `Ver OC-${a.order_id}`, 'text-link')}</small>` : ''}`,
        editor && ['pending', 'approved'].includes(a.status)
          ? `<div class="inline">
              ${a.status === 'pending' ? form('approval-decide', hidden('id', a.id) + hidden('decision', 'approve'), 'Aprobar') : ''}
              ${a.supplier ? form('approval-decide', hidden('id', a.id) + hidden('decision', 'order'), 'Autorizar OC') : '<span class="muted">Asigna proveedor</span>'}
              ${form('approval-decide', hidden('id', a.id) + hidden('decision', 'reject'), 'Rechazar')}
            </div>`
          : '—'
      ]),
      'No hay propuestas enviadas a la bandeja de aprobación. Selecciona una recomendación arriba para revisarla y autorizarla.'));

  return filters + statsStrip + comparisonPanel + recTable + inboxPanel;
}

export function warehousePage(db, q, products, locations, editor, form, draftPick = {}) {
  const overview = warehouseLocationsOverview(db);
  const picks = pickOrdersList(db, { status: q.get('estado') ?? '' });
  const selectedPickId = Number(q.get('pedido'));
  const detail = selectedPickId > 0 ? pickOrderDetail(db, selectedPickId) : null;

  const typeLabel = t => ({
    storage: 'Almacenaje', receiving: 'Recepción', picking: 'Picking', staging: 'Preparación', quarantine: 'Cuarentena'
  }[t] ?? e(t));

  let html = panel('Ubicaciones, posiciones y capacidad',
    table(['Almacén / Ubicación', 'Posición (Z-P-R-N)', 'Tipo', 'SKUs activos', 'Ocupación', 'Capacidad', 'Lotes por vencer'],
      overview.map(loc => [
        `<strong>${e(loc.place)}</strong>`,
        `<code>${e(loc.positionCode)}</code>`,
        badge(typeLabel(loc.location_type), loc.location_type === 'quarantine' ? 'danger' : loc.location_type === 'picking' ? 'good' : 'neutral'),
        `<span class="num">${loc.skuCount}</span>`,
        `<span class="num">${quantity(loc.occupiedStorage)} u.</span>`,
        loc.capacity !== null
          ? `<span class="num">${quantity(loc.capacity)} u. (${loc.utilizationPct}%)</span>`
          : '<span class="muted">Sin límite</span>',
        loc.expiringLots > 0 ? badge(String(loc.expiringLots), 'warn') : '<span class="num">0</span>'
      ])),
    link('/catalogo#locations', 'Editar estructura', 'text-link'));

  const pickStateBadge = st => ({
    open: badge('Abierto', 'warn'),
    picking: badge('En surtido', 'warn'),
    packed: badge('Empacado', 'good'),
    dispatched: badge('Despachado', 'good'),
    cancelled: badge('Cancelado', 'neutral')
  }[st] ?? badge(e(st), 'neutral'));

  html += panel('Preparación de pedidos y picking',
    table(['Pedido', 'Ubicación', 'Prioridad', 'Avance', 'Estado', 'Creado UTC', 'Acción'],
      picks.map(p => [
        link(`/almacenes?pedido=${p.id}#pedido`, e(p.reference), 'text-link') + (p.note ? `<small>${e(p.note)}</small>` : ''),
        e(p.place), priorityBadge(p.priority),
        `<span class="num">${quantity(p.picked_qty)} / ${quantity(p.total_qty)} (${p.line_count} r.)</span>`,
        pickStateBadge(p.status), `<span class="num">${date(p.created_at)}</span>`,
        link(`/almacenes?pedido=${p.id}#pedido`, 'Abrir', 'secondary')
      ]),
      'No hay pedidos de preparación registrados.'),
    editor ? link('/almacenes?nuevo=1#nuevo-pedido', 'Nuevo pedido de picking', 'primary') : '');

  if (editor && (q.has('nuevo') || draftPick.reference)) {
    const lineTpl = item => `<div class="purchase-line">${select('Producto', 'item', products, item?.product, true)}
      ${field('Cantidad a surtir', 'qty', item?.quantity, 'inputmode="decimal" placeholder="0.000"')}</div>`;
    html += `<div id="nuevo-pedido">${panel('Nuevo pedido de preparación / picking',
      form('pick-create',
        field('Referencia de pedido', 'reference', draftPick.reference, 'required maxlength="64" placeholder="PK-2026-001"') +
        select('Ubicación de surtido', 'location', locations, draftPick.location) +
        select('Prioridad', 'priority', [['critical', 'Crítica'], ['high', 'Alta'], ['normal', 'Normal'], ['low', 'Baja']], draftPick.priority ?? 'normal') +
        field('Nota / cliente', 'note', draftPick.note, 'maxlength="240"') +
        `<fieldset class="wide"><legend>Renglones a surtir</legend><div data-lines>${(draftPick.lines ?? [{}, {}]).map(lineTpl).join('')}</div>
        <template data-line>${lineTpl({})}</template><button type="button" class="secondary" data-add-line hidden>Agregar renglón</button></fieldset>`,
        'Crear pedido'))}</div>`;
  }

  if (detail) {
    const { order, lines } = detail;
    const editable = editor && !['dispatched', 'cancelled'].includes(order.status);
    const pickScanBar = editable ? `<div class="scan-bar" data-scan-bar data-scan-mode="pick">
      <label>Escanear código HID / GTIN / GS1-128 para validar renglón<input type="search" data-scan-input placeholder="Escanea producto o lote del pedido y pulsa Enter" autocomplete="off" maxlength="160"></label>
      <button type="button" class="secondary" data-scan-btn>Ubicar renglón</button>
      <span class="scan-status muted" data-scan-status aria-live="polite"></span>
      <small class="wide muted">${e(BARCODE_DISCLAIMER)}</small>
    </div>` : '';
    html += `<div id="pedido">${panel(`Pedido ${e(order.reference)}`,
      `<div class="notice order-summary"><div class="meta-strip"><strong>${e(order.place)}</strong>${priorityBadge(order.priority)}${pickStateBadge(order.status)}</div>
      ${order.note ? `<p class="order-note">${e(order.note)}</p>` : ''}</div>` +
      pickScanBar +
      table(['Producto', 'Solicitado', 'Preparado', 'Disponible', 'Lotes sugeridos (FEFO/FIFO)', 'Validar cantidad'],
        lines.map(l => [
          `<strong data-pick-sku="${e(l.sku)}">${e(l.sku)}</strong><small>${e(l.product_name)}</small>`,
          `<span class="num">${quantity(l.quantity)} ${e(l.unit)}</span>`,
          `<span class="num">${quantity(l.picked)}</span>`,
          `<span class="num ${l.available_stock < l.quantity ? 'delta-neg' : ''}">${quantity(l.available_stock)}</span>`,
          l.suggestedLots.length
            ? l.suggestedLots.map(s => `<small><code>${e(s.lot_code)}</code> · ${quantity(s.balance)} ${s.expiry_date ? `(vence ${e(s.expiry_date)})` : ''}</small>`).join('')
            : '<span class="muted">Sin lotes asignados</span>',
          editable ? form('pick-update',
            hidden('id', order.id) + hidden('line', l.id) +
            field('Preparado', 'picked', displayQty(l.picked || l.quantity), 'required inputmode="decimal" class="qty-input"') +
            (l.suggestedLots.length ? select('Lote', 'lot_id', l.suggestedLots.map(s => [s.lot_id, `${s.lot_code} (${quantity(s.balance)})`]), l.lot_id ?? l.suggestedLots[0].lot_id, true) : ''),
            'Validar') : '—'
        ])) +
      (editable ? `<div class="inline pick-actions">
        ${form('pick-dispatch', hidden('id', order.id) + hidden('note', `Despacho pedido ${order.reference}`), 'Despachar y descontar existencias')}
        ${form('pick-cancel', hidden('id', order.id) + hidden('note', `Cancelación ${order.reference}`), 'Cancelar pedido')}
      </div>` : ''),
      pickStateBadge(order.status))}</div>`;
  }
  return html;
}

export function suppliersPage(db, q, products, admin, form, draftSp = {}) {
  const scorecards = supplierScorecards(db);
  const catalog = supplierCatalogRows(db, { supplierId: Number(q.get('proveedor')) || 0 });
  const compareProductId = Number(q.get('comparar')) || (products[0]?.[0] ?? 0);
  const comparison = compareProductId ? compareSuppliersForProduct(db, compareProductId) : [];

  let html = panel('Proveedores, calendarios y cumplimiento histórico',
    table(['Proveedor', 'Plazo y variabilidad', 'Moneda', 'Calendario (Ped. / Ent.)', 'SKUs', 'OC abiertas', 'OTIF %', 'Cumplimiento cant.', 'Diferencias'],
      scorecards.map(s => [
        `<strong>${e(s.name)}</strong>${s.payment_terms ? `<small>${e(s.payment_terms)}</small>` : ''}`,
        `<span class="num">${s.lead} d${s.lead_std_days > 0 ? ` ± ${s.lead_std_days} d` : ''}</span>${s.avgObservedLeadDays !== null ? `<small>Real: ${s.avgObservedLeadDays}d</small>` : ''}`,
        badge(e(s.currency || 'MXN'), 'neutral'),
        `<span class="num">${e(s.order_days || '1-5')} / ${e(s.delivery_days || '1-5')}</span>`,
        `<span class="num">${s.catalogSkuCount}</span>`,
        `<span class="num">${s.openOrders}</span>`,
        s.onTimeRatePct !== null ? badge(`${s.onTimeRatePct}%`, s.onTimeRatePct >= 90 ? 'good' : s.onTimeRatePct >= 75 ? 'warn' : 'danger') : '<span class="muted">Sin recepciones</span>',
        s.fillRatePct !== null ? `<span class="num">${s.fillRatePct}%</span>` : '—',
        s.discrepancyLines > 0 ? badge(String(s.discrepancyLines), 'warn') : '<span class="num">0</span>'
      ]),
      'No hay proveedores registrados.'),
    admin ? link('/catalogo#suppliers', 'Editar proveedores', 'text-link') : '');

  html += `<div id="comparar">${panel('Comparación de proveedores por producto',
    `<form class="filters" method="get" action="/proveedores#comparar">
      ${select('Producto a comparar', 'comparar', products, String(compareProductId))}
      ${button('Comparar', 'secondary')}
    </form>` +
    table(['Proveedor', 'Precio unitario', 'Moneda', 'MOQ', 'Múltiplo', 'Plazo efectivo', 'σ plazo', 'OTIF %', 'Puntaje', 'Selección'],
      comparison.map(c => [
        `<strong>${e(c.supplierName)}</strong>${c.supplierSku ? `<small>${e(c.supplierSku)}</small>` : ''}`,
        `<span class="num">${moneyNum(c.unitPrice)}</span>`, badge(e(c.currency), 'neutral'),
        `<span class="num">${quantity(c.moq)}</span>`, `<span class="num">${quantity(c.packMultiple)}</span>`,
        `<span class="num">${c.effectiveLeadDays} d</span><small>Llega ${e(c.expectedDeliveryDate)}</small>`,
        `<span class="num">${c.effectiveLeadStdDays} d</span>`,
        c.onTimeRatePct !== null ? `<span class="num">${c.onTimeRatePct}%</span>` : '—',
        `<strong class="num">${c.compositeScore}</strong>`,
        c.recommended ? badge('Recomendado', 'good') : badge('Alternativa', 'neutral')
      ]),
      'Registra al menos un proveedor o condición comercial para este producto.'))}</div>`;

  const spForm = admin ? `<details ${draftSp.product_id ? 'open' : ''}><summary>Agregar o actualizar condición comercial por proveedor</summary>` +
    form('supplier-product',
      select('Proveedor', 'supplier_id', choice(all(db, 'SELECT id,name FROM suppliers ORDER BY name')), draftSp.supplier_id) +
      select('Producto', 'product_id', products, draftSp.product_id) +
      field('SKU del proveedor (opcional)', 'supplier_sku', draftSp.supplier_sku, 'maxlength="64"') +
      field('Precio unitario', 'unit_price', draftSp.unit_price ?? '0', 'required inputmode="decimal"') +
      field('Moneda (ISO 3)', 'currency', draftSp.currency ?? 'MXN', 'required maxlength="3"') +
      field('MOQ (mínimo de compra)', 'moq', draftSp.moq ?? '1', 'required inputmode="decimal"') +
      field('Múltiplo de empaque', 'pack_multiple', draftSp.pack_multiple ?? '1', 'required inputmode="decimal"') +
      field('Plazo en días', 'lead_days', draftSp.lead_days ?? '7', 'required type="number" min="1" max="365"') +
      field('Variabilidad del plazo σ (días)', 'lead_std_days', draftSp.lead_std_days ?? '0', 'inputmode="decimal"') +
      `<label class="checkbox"><input type="checkbox" name="preferred" value="1"${draftSp.preferred === '1' ? ' checked' : ''}> Marcar como proveedor preferido</label>`,
      'Guardar condición') + `</details>` : '';

  html += panel('Catálogo comercial por proveedor (precios, MOQ y múltiplos)',
    table(['SKU', 'Proveedor', 'SKU prov.', 'Precio', 'MOQ', 'Múltiplo', 'Plazo ± σ', 'Preferido'],
      catalog.map(r => [
        `<strong>${e(r.sku)}</strong><small>${e(r.product_name)}</small>`,
        e(r.supplier_name), e(r.supplier_sku || '—'),
        `<span class="num">${moneyNum(r.unit_price)} ${e(r.currency)}</span>`,
        `<span class="num">${quantity(r.moq)}</span>`, `<span class="num">${quantity(r.pack_multiple)}</span>`,
        `<span class="num">${r.lead_days} d ± ${r.lead_std_days} d</span>`,
        r.preferred ? badge('Preferido', 'good') : '—'
      ]),
      'Todavía no hay condiciones comerciales específicas por proveedor.') + spForm);

  return html;
}

export function forecastPage(db, q, locations) {
  const loc = Number(q.get('location')) || 0;
  const horizon = [7, 14, 28].includes(Number(q.get('horizon'))) ? Number(q.get('horizon')) : 7;
  const categoryFilter = q.get('category') ?? '';
  const evalData = evaluatePortfolioForecasts(db, { location: loc, horizon });
  const categories = [...new Set(evalData.skus.map(s => s.category))].sort();
  const filteredSkus = categoryFilter ? evalData.skus.filter(s => s.category === categoryFilter) : evalData.skus;

  const fmtMae = obj => obj ? `<span class="num">${quantity(Math.round(obj.avgMae))}</span>` : '<span class="muted">—</span>';
  const fmtSkuMae = m => m?.score ? `<span class="num">${quantity(Math.round(m.score.mae))}</span>` : '<span class="muted">—</span>';

  let html = panel('Evaluación cronológica avanzada de pronósticos (sin fuga temporal)',
    `<form class="filters" method="get" action="/pronostico">
      ${select('Ubicación', 'location', [[0, 'Todas las ubicaciones'], ...locations], String(loc))}
      ${select('Horizonte', 'horizon', [['7', '7 días'], ['14', '14 días'], ['28', '28 días']], String(horizon))}
      ${select('Categoría', 'category', categories.map(c => [c, c]), categoryFilter, true)}
      ${button('Evaluar', 'secondary')}
    </form>
    <p class="muted note">Cada origen móvil entrena estrictamente con días anteriores al corte y evalúa la demanda acumulada del horizonte (${horizon}d). Se comparan Naive, Seasonal Naive (7d), Media móvil 28d, Croston-SBA y SES (α=0.2) sin introducir ML no verificado.</p>
    <div class="meta-strip note">
      ${badge(`${evalData.totalSkus} SKUs analizados`, 'neutral')}
      ${badge(`${evalData.evaluatedSkus} con ≥ 8 orígenes completos`, 'good')}
      ${badge(`Horizonte ${horizon} días`, 'neutral')}
    </div>`);

  const methodOrder = ['naive', 'seasonal_naive', 'ma28', 'croston_sba', 'ses'];
  html += `<details class="panel assumptions-box" open><summary>Supuestos estadísticos y criterio de selección</summary>
    <dl class="facts">
      <div><dt>Validación sin fuga</dt><dd>Orígenes móviles cronológicos<small>Mínimo 28 días previos y ≥ 8 orígenes</small></dd></div>
      <div><dt>Selección parsimoniosa</dt><dd>MA28 y Croston-SBA núcleo<small>Seasonal Naive / SES solo si mejoran MAE ≥ 15% (≥ 12 orígenes)</small></dd></div>
      <div><dt>Incertidumbre combinada</dt><dd>σ_LT = √(σ_d,L² + (μ_d · σ_L)²)<small>Integra error residual empírico y variabilidad de plazo del proveedor</small></dd></div>
      <div><dt>Política de ML</dt><dd>Sin ML opaco no validado<small>Evidencia empírica UCI Online Retail (200 SKUs reales)</small></dd></div>
    </dl>
  </details>`;
  html += panel('Comparativa agregada por método (MAE promedio en el horizonte)',
    table(['Método', 'SKUs evaluados', 'MAE promedio', 'Sesgo promedio'],
      methodOrder.map(m => {
        const s = evalData.overall[m];
        return [
          `<strong>${methodLabel(m)}</strong>`,
          s ? `<span class="num">${s.skus}</span>` : '0',
          s ? `<span class="num">${quantity(Math.round(s.avgMae))}</span>` : 'Sin datos suficientes',
          s ? `<span class="num">${quantity(Math.round(s.avgBias))}</span>` : '—'
        ];
      })));

  html += `<div class="split">
    ${panel('Evaluación por comportamiento de demanda (ADI / CV²)',
      table(['Comportamiento', 'Naive', 'Seasonal 7d', 'MA28', 'Croston-SBA', 'SES'],
        evalData.byBehavior.map(g => [
          behaviorBadge(g.name),
          ...methodOrder.map(m => fmtMae(g.metrics[m]))
        ])))}
    ${panel('Evaluación por categoría y variabilidad',
      table(['Categoría', 'Naive', 'Seasonal 7d', 'MA28', 'Croston-SBA', 'SES'],
        evalData.byCategory.map(g => [
          e(g.name),
          ...methodOrder.map(m => fmtMae(g.metrics[m]))
        ])))}
  </div>`;

  html += panel('Detalle por SKU: mejor método, incertidumbre y variabilidad del plazo',
    table(['SKU', 'Categoría', 'Comportamiento', 'Mejor método', 'MAE MA28 / SBA / Seas.', 'Banda horizonte (P50 / P80 / P95)', 'Stock seg. (con σ plazo)'],
      filteredSkus.map(s => [
        `<strong>${e(s.sku)}</strong><small>${e(s.name)}</small>`,
        e(s.category),
        `${behaviorBadge(s.classification.behavior)}<small>ADI ${s.classification.adi ?? '—'} · CV² ${s.classification.cv2 ?? '—'}</small>`,
        badge(methodLabel(s.bestMethod), 'good'),
        `${fmtSkuMae(s.methods.ma28)} / ${fmtSkuMae(s.methods.croston_sba)} / ${fmtSkuMae(s.methods.seasonal_naive)}`,
        `<span class="num">${quantity(s.intervals.p50)} / ${quantity(s.intervals.p80)} / ${quantity(s.intervals.p95)}</span> <small>${e(s.unit)}</small>`,
        `<strong class="num">${quantity(s.uncertainty.safetyStock)}</strong> <small>L=${s.lead}d ± ${s.leadStdDays}d (${Math.round(s.serviceLevel * 100)}%)</small>`
      ])));
  return html;
}

export function simulatorPage(db, q, locations) {
  const source = q.get('source') === 'synthetic' ? 'synthetic' : 'historical';
  const loc = Number(q.get('location')) || 0;
  const days = Math.min(90, Math.max(14, Number(q.get('days')) || 45));
  const preset = ['normal', 'demand_spike', 'supply_disruption', 'expiry_stress'].includes(q.get('preset')) ? q.get('preset') : 'normal';
  const holdingRate = Math.min(80, Math.max(1, Number(q.get('holding')) || 20));
  const serviceTarget = [0.9, 0.95, 0.98, 0.99].includes(Number(q.get('service'))) ? Number(q.get('service')) : 0.95;
  const seed = Math.max(1, Math.min(999999, Number(q.get('seed')) || 2026));

  const dataset = buildSimulationDataset(db, { source, location: loc, days, scenarioPreset: preset, seed });
  const sim = runPolicySimulation(dataset, { holdingRateAnnualPct: holdingRate, serviceLevelTarget: serviceTarget });

  const exportParams = new URLSearchParams({
    source: dataset.sourceType, location: String(loc), days: String(days), preset, holding: String(holdingRate), service: String(serviceTarget), seed: String(seed)
  });

  const controls = panel('Configuración de escenario de negocio',
    `<form class="form-grid" method="get" action="/simulacion">
      ${select('Fuente de demanda y suministro', 'source', [
        ['historical', 'Histórica real (libro de movimientos)'],
        ['synthetic', 'Sintética determinista (6 arquetipos de demanda)']
      ], source)}
      ${select('Ubicación (modo histórico)', 'location', [[0, 'Todas las ubicaciones'], ...locations], String(loc))}
      ${select('Escenario de estrés', 'preset', [
        ['normal', 'Operación nominal'],
        ['demand_spike', 'Pico de demanda (+30–35%)'],
        ['supply_disruption', 'Disrupción de proveedores (+50–60% plazo)'],
        ['expiry_stress', 'Estrés de caducidad (vida útil reducida)']
      ], preset)}
      ${field('Horizonte simulado (días)', 'days', String(days), 'type="number" min="14" max="90"')}
      ${field('Costo anual de almacenamiento (%)', 'holding', String(holdingRate), 'type="number" min="1" max="80"')}
      ${select('Nivel de servicio objetivo', 'service', [['0.9', '90%'], ['0.95', '95%'], ['0.98', '98%'], ['0.99', '99%']], String(serviceTarget))}
      ${field('Semilla determinista', 'seed', String(seed), 'type="number" min="1" max="999999"')}
      <div class="form-actions inline">${button('Ejecutar simulación')}${link('/export/simulation?' + exportParams, 'Descargar CSV de simulación', 'secondary')}</div>
    </form>
    <p class="notice ${sim.sourceType === 'historical' ? 'success' : ''}" role="status">
      <strong>Fuente de datos:</strong> ${e(sim.sourceLabel)} · <strong>${sim.skuCount} SKUs</strong> evaluados durante <strong>${sim.days} días</strong> bajo idénticas realizaciones de demanda y retrasos de entrega.
    </p>`);

  const maxStockouts = Math.max(1, ...sim.policies.map(p => p.stockoutDays));
  const svgChart = `<div class="sim-bars" role="img" aria-label="Comparación visual de nivel de servicio y días de desabasto por política">
    ${sim.policies.map(p => `<div class="sim-bar-row">
      <div class="sim-bar-label"><strong>${e(p.label)}</strong><small>Nivel servicio ${p.fillRatePct}% · ${p.stockoutDays} días stockout</small></div>
      <meter class="sim-meter" min="0" max="100" value="${Math.min(100, p.fillRatePct)}">${p.fillRatePct}%</meter>
      <meter class="sim-meter danger" min="0" max="${maxStockouts}" value="${p.stockoutDays}">${p.stockoutDays}</meter>
    </div>`).join('')}
  </div>`;

  const comparison = panel('Comparativa de políticas (Motor InventoryOps vs Baselines)',
    table([
      'Política', 'Nivel servicio', 'Stockouts (días/ev.)', 'Inv. promedio', 'Coste almacén',
      'Compras (OC / monto)', 'Demanda no atendida', 'Inmovilizado', 'Vencido', 'Capital comprometido'
    ], sim.policies.map(p => [
      `<strong>${e(p.label)}</strong>`,
      `${badge(`${p.fillRatePct}%`, p.fillRatePct >= 95 ? 'good' : p.fillRatePct >= 88 ? 'warn' : 'danger')}<small>${p.deltaFillRatePct >= 0 ? '+' : ''}${p.deltaFillRatePct} pts vs base</small>`,
      `<span class="num">${p.stockoutDays}d / ${p.stockoutEvents}</span>`,
      `<span class="num">${quantity(p.avgInventoryUnits)}</span><small>${moneyNum(p.avgInventoryValueCents)}</small>`,
      `<span class="num">${moneyNum(p.holdingCostCents)}</span>`,
      `<span class="num">${p.orderCount} OC</span><small>${moneyNum(p.purchaseCostCents)}</small>`,
      `<span class="num">${quantity(p.unmetDemandUnits)}</span><small>${moneyNum(p.unmetDemandValueCents)}</small>`,
      `<span class="num">${quantity(p.immobilizedUnits)}</span><small>${moneyNum(p.immobilizedValueCents)}</small>`,
      p.expiredUnits > 0 ? `<span class="num delta-neg">${quantity(p.expiredUnits)}</span><small>${moneyNum(p.expiredValueCents)}</small>` : '<span class="num">0</span>',
      `<strong class="num">${moneyNum(p.committedCapitalCents)}</strong>`
    ])) + svgChart);

  const adaptive = sim.policies.find(p => p.code === 'inventoryops_fefo') ?? sim.policies.at(-1);
  const skuBreakdown = panel(`Desglose por SKU — ${e(adaptive.label)}`,
    table(['SKU', 'Demanda', 'Nivel servicio', 'Stockouts', 'Inv. promedio', 'Compras', 'No atendida', 'Vencido', 'Capital'],
      adaptive.skuResults.map(r => [
        `<strong>${e(r.sku)}</strong><small>${e(r.name)}</small>`,
        `<span class="num">${quantity(r.totalDemand)}</span>`,
        badge(`${r.fillRatePct}%`, r.fillRatePct >= 95 ? 'good' : r.fillRatePct >= 85 ? 'warn' : 'danger'),
        `<span class="num">${r.stockoutDays}d</span>`,
        `<span class="num">${quantity(r.avgInventoryUnits)}</span>`,
        `<span class="num">${r.orderCount} OC (${moneyNum(r.purchaseCostCents)})</span>`,
        `<span class="num">${quantity(r.unmetDemand)}</span>`,
        r.expiredUnits > 0 ? `<span class="num delta-neg">${quantity(r.expiredUnits)}</span>` : '<span class="num">0</span>',
        `<span class="num">${moneyNum(r.committedCapitalCents)}</span>`
      ])));

  return controls + comparison + skuBreakdown;
}

export function integrationsPanels(db, admin, editor, form, options = {}) {
  const profiles = all(db, 'SELECT * FROM integration_profiles ORDER BY active DESC, id DESC');
  const runs = all(db, `SELECT r.*, p.name AS profile_name, u.name AS actor_name
    FROM integration_runs r LEFT JOIN integration_profiles p ON p.id=r.profile_id
    JOIN users u ON u.id=r.actor ORDER BY r.id DESC LIMIT 20`);

  let html = panel('Exportaciones multiformato (Excel, Órdenes, Odoo, ERPNext)',
    `<p class="muted note">Conectores desacoplados del motor SQLite local. El libro Excel (.xls SpreadsheetML XML) incluye 3 hojas nativas (Existencias, Movimientos y Órdenes) con protección contra inyección de fórmulas.</p>
    <div class="download-list">
      ${link('/export/excel', 'Libro Excel completo (.xls)', 'primary')}
      ${link('/export/orders', 'Órdenes de compra (CSV)', 'secondary')}
      ${link('/export/odoo', 'Paquete Odoo (JSON)', 'secondary')}
      ${link('/export/erpnext', 'Paquete ERPNext (JSON)', 'secondary')}
    </div>`);

  if (editor) {
    const res = options.integrationResult;
    const prevVals = options.integrationValues ?? {};
    html += panel('Importador desacoplado con mapeo, validación y deduplicación',
      `<p class="muted note">Valida antes de escribir, detecta duplicados automáticamente y registra cada ejecución para auditoría y recuperación.</p>` +
      form('integration-run',
        select('Conector', 'connector_type', CONNECTOR_TYPES, prevVals.connector_type ?? 'pos_sales') +
        select('Modo de operación', 'mode', [
          ['pos_sales', 'Importar ventas POS (genera salidas auditables)'],
          ...(admin ? [['catalog', 'Importar catálogo externo (CSV / Excel XML / Odoo / ERPNext / JSON)']] : [])
        ], prevVals.mode ?? 'pos_sales') +
        select('Acción', 'dry_run', [['1', 'Solo validar (dry-run sin escribir)'], ['0', 'Validar y ejecutar importación']], prevVals.dry_run ?? '1') +
        textArea('Mapeo de columnas JSON (opcional, ej. {"sku":"codigo","quantity":"cant","ticket":"folio"})', 'mapping_json', prevVals.mapping_json ?? '{}', 'rows="2" class="csv-input" spellcheck="false"') +
        textArea('Carga útil (CSV, Excel XML o JSON de Odoo / ERPNext / POS)', 'payload', prevVals.payload ?? '', 'required class="csv-input" spellcheck="false" placeholder="sku,location,quantity,ticket\nEMP-001,A-01,2,TKT-1001"'),
        'Ejecutar conector') +
      (res ? `<section class="preview"><h3>Resultado de sincronización #${res.runId}</h3>
        <div class="meta-strip note">
          ${badge('Estado: ' + e(res.status), res.status === 'completed' || res.status === 'validated' ? 'good' : 'danger')}
          ${badge(`${res.totalRows} recibidos`, 'neutral')}
          ${badge(`${res.validRows?.length ?? 0} válidos`, 'good')}
          ${badge(`${res.skippedDuplicates?.length ?? 0} duplicados omitidos`, 'warn')}
          ${badge(`${res.errors?.length ?? 0} errores`, res.errors?.length ? 'danger' : 'neutral')}
        </div>
        ${res.errors?.length ? `<ul class="notice error">${res.errors.map(err => `<li>${e(err)}</li>`).join('')}</ul>` : ''}
      </section>` : ''));
  }

  if (admin) {
    html += panel('Perfiles de integración configurados',
      table(['Perfil', 'Conector', 'Dirección', 'Mapeo', 'Estado'],
        profiles.map(p => [
          e(p.name), badge(e(p.connector_type), 'neutral'), e(p.direction),
          `<code>${e(p.mapping_json.slice(0, 80))}</code>`,
          p.active ? badge('Activo', 'good') : badge('Inactivo', 'neutral')
        ]), 'Sin perfiles guardados aún.') +
      `<details><summary>Nuevo perfil de integración</summary>` +
      form('integration-profile',
        field('Nombre del perfil', 'name', '', 'required maxlength="100"') +
        select('Conector', 'connector_type', CONNECTOR_TYPES, 'csv') +
        select('Dirección', 'direction', [['import', 'Importación'], ['export', 'Exportación'], ['bidirectional', 'Bidireccional']], 'bidirectional') +
        textArea('Mapeo de campos (JSON)', 'mapping_json', '{"sku":"sku","name":"name"}', 'rows="2" class="csv-input" spellcheck="false"') +
        textArea('Configuración del destino (JSON sin secretos)', 'config_json', '{}', 'rows="2" class="csv-input" spellcheck="false"'),
        'Guardar perfil') + `</details>`);
  }

  html += panel('Registro de sincronizaciones, reintentos y recuperación',
    `<p class="muted note">API REST autenticada disponible en <code>POST /api/v1/integrations/import</code> (JSON con <code>dryRun</code> e <code>idempotencyKey</code>) y <code>GET /api/v1/integrations/runs</code>. Las importaciones de ventas POS se ejecutan en una sola transacción atómica.</p>` +
    table(['Run', 'Conector', 'Estado', 'Filas', 'Importadas', 'Duplicados', 'Errores', 'Responsable / Fecha', 'Recuperación'],
      runs.map(r => [
        `#${r.id}${r.profile_name ? `<small>${e(r.profile_name)}</small>` : ''}`,
        badge(e(r.connector_type), 'neutral'),
        r.status === 'completed' || r.status === 'recovered' ? badge(e(r.status), 'good') : r.status === 'validated' ? badge('validado', 'neutral') : badge('fallido', 'danger'),
        `<span class="num">${r.total_rows}</span>`, `<span class="num">${r.imported_rows}</span>`,
        `<span class="num">${r.skipped_duplicates}</span>`, `<span class="num">${r.error_count}</span>`,
        `${e(r.actor_name)}<small>${date(r.started_at)}</small>`,
        r.status === 'failed' && r.retry_payload && editor
          ? form('integration-retry', hidden('run_id', r.id), 'Reintentar')
          : r.recovered_by_run ? badge(`Recuperado (#${r.recovered_by_run})`, 'good') : '<span class="muted">—</span>'
      ]), 'No se han ejecutado sincronizaciones todavía.'));

  return html;
}
