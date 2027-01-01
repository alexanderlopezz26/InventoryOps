import { all, balance, one, key, displayQty, InputError, SCHEMA_VERSION } from './inventory.mjs';
import { analyze, historyRows, historyScope, locationCountSheet, locationsQuery, paginate, productsQuery, stockRows, supplierReplenishmentGroups } from './reports.mjs';
import { loadPlan } from './planning.mjs';
import { loadPortfolio, portfolioLimit } from './portfolio.mjs';
import { validate } from './backup.mjs';
import { expiringLotsReport } from './traceability.mjs';
import { cycleCountDueList, pickOrdersList } from './warehouse.mjs';
import { listReplenishmentApprovals } from './optimization.mjs';
import { BARCODE_DISCLAIMER } from './barcode.mjs';
import {
  alertsCenterPage, traceabilityPanels, cycleCountPoliciesPanel, replenishmentInboxPage,
  warehousePage, suppliersPage, forecastPage, simulatorPage, integrationsPanels
} from './views-ops.mjs';
import {
  e, quantity, number, date, hidden, field, select, choice, textArea,
  button, badge, link, panel, table, iconSvg, brandMark, themeControl, renderDocument
} from './ui.mjs';

const actionLabels = {
  in: 'Entrada', out: 'Salida por demanda', return_in: 'Devolución de cliente', return_out: 'Devolución a proveedor',
  adjust_in: 'Ajuste positivo', adjust_out: 'Ajuste negativo', transfer: 'Transferencia', count: 'Conteo físico',
  receive: 'Recepción', order: 'Orden de compra', close: 'Cierre de orden', master: 'Catálogo', product: 'Producto',
  import: 'Importación', user: 'Alta de usuario', 'user-status': 'Estado de cuenta', 'user-password': 'Cambio de contraseña',
  setup: 'Configuración inicial', 'supplier-product': 'Condición proveedor', 'cycle-policy': 'Política conteo cíclico',
  'pick-create': 'Nuevo pedido picking', 'pick-update': 'Preparación picking', 'pick-dispatch': 'Despacho picking',
  'pick-cancel': 'Cancelación picking', 'approval-create': 'Propuesta reposición', 'approval-decide': 'Decisión reposición',
  'integration-profile': 'Perfil integración'
};
const roleLabels = { admin: 'Administrador', operator: 'Operador', reader: 'Consulta' };
const qtyAttrs = 'required inputmode="decimal" placeholder="0.000"';
const navGroups = [
  {
    group: 'Operación',
    items: [
      ['/', 'Resumen', 'grid'],
      ['/alertas', 'Alertas', 'alert'],
      ['/existencias', 'Existencias', 'layers'],
      ['/movimientos', 'Movimientos', 'flow'],
      ['/almacenes', 'Almacenes', 'warehouse'],
      ['/conteos', 'Conteos', 'check']
    ]
  },
  {
    group: 'Abastecimiento',
    items: [
      ['/reposicion', 'Reposición', 'inbox'],
      ['/compras', 'Compras', 'cart'],
      ['/proveedores', 'Proveedores', 'truck']
    ]
  },
  {
    group: 'Inteligencia',
    items: [
      ['/pronostico', 'Pronóstico', 'forecast'],
      ['/simulacion', 'Simulación', 'sim'],
      ['/planificacion', 'Planificación', 'plan'],
      ['/analisis', 'Análisis', 'chart']
    ]
  },
  {
    group: 'Sistema',
    items: [
      ['/catalogo', 'Catálogo', 'box'],
      ['/datos', 'Importar y exportar', 'file'],
      ['/configuracion', 'Configuración', 'settings'],
      ['/admin', 'Administración', 'lock']
    ]
  }
];
const nav = navGroups.flatMap(g => g.items);

export function errorPage(status, message = '') {
  const headings = {
    400: 'Solicitud inválida',
    401: 'Autenticación requerida',
    403: 'Acceso denegado',
    404: 'Página no encontrada',
    405: 'Método no permitido',
    409: 'Conflicto de operación',
    429: 'Demasiados intentos',
    500: 'Error interno del servidor',
    503: 'Servicio temporalmente no disponible'
  };
  const title = headings[status] ?? 'Error';
  return renderDocument(title, `<main class="access"><div class="access-copy">
    <div class="access-top"><div class="brand">${brandMark}</div>${themeControl(true)}</div>
    <div class="access-hero"><span class="eyebrow">HTTP ${e(status)}</span>
    <h1>${e(title)}</h1>
    <p>${e(message || 'No se pudo completar la solicitud.')}</p></div>
    <div class="access-foot">${iconSvg('alert', 16)}<span>InventoryOps</span></div>
    </div><section class="access-form"><h2>Recuperación</h2>
    <p>Puedes volver al panel principal o intentar nuevamente la operación.</p>
    <div class="inline">${link('/', 'Volver al inicio', 'primary')}</div>
    </section></main>`, 'access-body');
}

export function remoteGate(error = '', remoteHost = '') {
  return renderDocument('Acceso remoto protegido', `<main class="access"><div class="access-copy">
    <div class="access-top"><div class="brand">${brandMark}</div>${themeControl(true)}</div>
    <div class="access-hero"><span class="eyebrow">Túnel HTTPS protegido</span>
    <h1>Verificación de acceso remoto.</h1>
    <p>Este espacio local está protegido con una clave criptográfica de 256 bits generada por InventoryOps antes de mostrar el acceso de usuario.</p></div>
    <div class="access-foot">${iconSvg('shield', 16)}<span>${e(remoteHost || 'Acceso remoto Cloudflare')}</span></div>
    </div><section class="access-form"><h2>Ingresa la clave remota</h2>
    <p>Copia la clave de 256 bits mostrada en el lanzador de escritorio de InventoryOps. Después iniciarás sesión con tu cuenta habitual.</p>
    ${error ? `<p role="alert" class="notice error" tabindex="-1">${e(error)}</p>` : ''}
    <form method="post" action="/remote-auth" class="stack">
    <label>Clave de acceso remoto<input type="password" name="remote_key" required maxlength="128" autocomplete="off" autofocus></label>
    ${button('Validar clave remota')}</form></section></main>`, 'access-body');
}

export function login(setup, error = '', demoMode = false) {
  const title = setup ? 'Configura tu espacio' : 'Inicia sesión';
  const demoBlock = demoMode ? `<div class="demo-box">
    <form method="post" action="/demo-login" class="stack">
      <button type="submit" class="secondary">Entrar como Operador Demo (1 clic)</button>
    </form>
    <p class="muted note">Sandbox público de demostración: los datos se reinician periódicamente. No ingreses información confidencial.</p>
  </div>` : '';
  const quickGuide = `<details class="quick-guide">
    <summary>Guía rápida de uso (3 pasos)</summary>
    <ol>
      <li>Revisa alertas de existencias, vencimientos FEFO y tareas pendientes en Resumen o en la bandeja de Reposición.</li>
      <li>Registra movimientos con lotes/series, escaneo GTIN/GS1-128, picking de almacén y conteos cíclicos auditables.</li>
      <li>Evalúa pronósticos cronológicos en Pronóstico, compara proveedores y simula políticas en Simulación.</li>
    </ol>
  </details>`;
  return renderDocument(title, `<main class="access"><div class="access-copy">
    <div class="access-top"><div class="brand">${brandMark}</div>${themeControl(true)}</div>
    <div class="access-hero"><span class="eyebrow">Operación de inventario</span>
    <h1>Tu inventario,<br>en orden.</h1>
    <p>Controla existencias trazables, gestiona almacenes y proveedores, y toma mejores decisiones de abastecimiento local-first.</p></div>
    <div class="access-foot">${iconSvg('layers', 16)}<span>Libro inmutable en SQLite local</span></div>
    </div><section class="access-form"><h2>${title}</h2>${setup ? '<p>Crea la primera cuenta de administrador. Opcionalmente puedes precargar un catálogo operativo de ejemplo.</p>' : '<p>Accede con tu usuario asignado para consultar o registrar operaciones.</p>'}
    ${error ? `<p role="alert" class="notice error" tabindex="-1">${e(error)}</p>` : ''}
    <form method="post" action="/${setup ? 'setup' : 'login'}" class="stack">
    ${field('Usuario', 'name', '', 'required maxlength="64" autocomplete="username" autofocus')}
    <label>Contraseña<input type="password" name="password" required maxlength="128" ${setup ? 'minlength="14" autocomplete="new-password"' : 'autocomplete="current-password"'}></label>
    ${setup ? '<label class="checkbox"><input type="checkbox" name="demo" value="1"> Precargar catálogo operativo de ejemplo</label>' : ''}
    ${button(setup ? 'Crear espacio' : 'Entrar')}</form>${demoBlock}${quickGuide}</section></main>`, 'access-body');
}

function chart(rows) {
  const data = new Map();
  for (const point of rows[0]?.daily.slice(-28) ?? []) data.set(point.date, point.quantity);
  if (!data.size) return '<p class="empty">Registra salidas para ver la evolución diaria de un producto.</p>';
  const points = [...data];
  const max = Math.max(1, ...data.values());
  const avg = points.reduce((sum, [, val]) => sum + val, 0) / points.length;
  const width = 560, height = 160, padTop = 14, padBottom = 10;
  const usableH = height - padTop - padBottom;
  const barW = Math.max(6, (width / points.length) - 4);
  const avgY = (height - padBottom - (avg / max) * usableH).toFixed(1);
  const bars = points.map(([d, value], idx) => {
    const h = Math.max(2, (value / max) * usableH);
    const x = (idx * (width / points.length) + 2).toFixed(1);
    const y = (height - padBottom - h).toFixed(1);
    return `<rect class="chart-bar" x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${e(d)} — ${quantity(value)} ${e(rows[0].unit)}</title></rect>`;
  }).join('');
  const skuOptions = rows.filter(r => r.daily?.length).slice(0, 40)
    .map(r => `<option value="${r.id}">${e(r.sku)} — ${e(r.name)}</option>`).join('');
  const skuSelector = rows.length > 1
    ? `<label class="sku-chart-picker"><span>Cambiar SKU</span><select data-sku-chart-select aria-label="Seleccionar SKU para graficar">${skuOptions}</select></label>`
    : '';
  return `<div class="sku-chart-box" data-sku-chart-box>${skuSelector}
    <div class="chart-caption" data-sku-caption><strong>${e(rows[0].sku)}</strong><span class="caption-name">${e(rows[0].name)}</span><span class="badge neutral">${e(rows[0].unit)}</span><span class="muted note">Prom: ${quantity(Math.round(avg))}/día</span></div>
    <div class="chart chart-svg-wrap" role="img" aria-label="Demanda diaria de ${e(rows[0].sku)}. Consulta los valores debajo.">
      <svg class="demand-svg" data-sku-svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
        <line class="chart-avg-line" x1="0" y1="${avgY}" x2="${width}" y2="${avgY}" stroke-dasharray="4 4"/>
        ${bars}
      </svg>
    </div><div class="chart-axis" data-sku-axis><span>${points[0][0]}</span><span>Máx: ${quantity(max)}</span><span>${points.at(-1)[0]}</span></div>
    <details><summary>Ver valores diarios</summary>${table(['Fecha', 'Salidas'], points.map(([d, value]) => [d, quantity(value)]))}</details></div>`;
}

function pager(basePath, q, paged) {
  if (paged.total === 0) return '';
  const summary = `<span class="muted note">Mostrando ${paged.start + 1}–${paged.end} de ${paged.total}</span>`;
  if (paged.totalPages <= 1) return `<div class="pager">${summary}</div>`;
  const href = targetPage => {
    const next = new URLSearchParams(q);
    if (targetPage <= 1) next.delete('page');
    else next.set('page', String(targetPage));
    const qs = next.toString();
    return basePath + (qs ? '?' + qs : '');
  };
  return `<div class="pager">${summary}<div class="inline">
    ${paged.page > 1 ? link(href(paged.page - 1), 'Anterior', 'text-link pagination') : ''}
    <span class="muted note">Página ${paged.page} / ${paged.totalPages}</span>
    ${paged.page < paged.totalPages ? link(href(paged.page + 1), 'Siguiente', 'text-link pagination') : ''}
  </div></div>`;
}

function scanBar(mode = 'move') {
  const heading = mode === 'receive'
    ? 'Escanear código HID / GTIN / GS1-128 / SSCC-18 para recepción'
    : 'Escanear código de barras, GTIN, GS1-128, SSCC-18 o SKU';
  const placeholder = mode === 'receive'
    ? 'Escanea etiqueta de bulto o producto para seleccionar renglón y lote'
    : 'Escanea código HID, GS1-128, SSCC-18 o escribe SKU y pulsa Enter';
  return `<div class="scan-bar" data-scan-bar data-scan-mode="${e(mode)}">
    <label>${heading}<input type="search" data-scan-input placeholder="${placeholder}" autocomplete="off" maxlength="160"></label>
    <button type="button" class="secondary" data-scan-btn>Buscar</button>
    <button type="button" class="secondary" data-camera-scan-btn hidden>Cámara</button>
    <span class="scan-status muted" data-scan-status aria-live="polite"></span>
    <small class="wide muted">${e(BARCODE_DISCLAIMER)}</small>
  </div>`;
}

function dashboard(db) {
  const rows = analyze(db);
  const low = rows.filter(row => row.low).length;
  const pending = one(db, 'SELECT COUNT(*) AS count FROM orders o WHERE closed=0 AND EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND l.received<l.quantity)').count;
  const expiring = expiringLotsReport(db, { daysAhead: 30 });
  const dueCounts = cycleCountDueList(db).filter(d => d.overdue);
  const openPicks = pickOrdersList(db).filter(p => !['dispatched', 'cancelled'].includes(p.status));
  const pendingApprovals = listReplenishmentApprovals(db, { status: 'pending' });
  const suggestedCount = rows.filter(r => r.suggestion > 0).length;

  const stats = [
    ['Productos registrados', rows.length, 'box', 'emerald'],
    ['Existencias bajas', low, 'alert', 'amber'],
    ['Órdenes pendientes', pending, 'cart', 'slate'],
    ['Valor a costo de referencia', number(rows.reduce((sum, row) => sum + row.stockValue, 0)), 'value', 'teal']
  ];
  const attention = rows.filter(row => row.risk || row.low || row.overdue).sort((a, b) => Number(b.risk) - Number(a.risk)).slice(0, 8);

  const taskStrip = `<section class="panel"><header class="panel-title"><h2>Acciones operativas prioritarias</h2>${link('/reposicion', 'Abrir bandeja de reposición', 'primary')}</header>
    <div class="action-grid">
      <a class="action-card" href="/reposicion"><span class="action-kicker">Reposición</span><strong>${suggestedCount} SKUs sugeridos</strong><small>${pendingApprovals.length} pendientes de aprobación</small></a>
      <a class="action-card" href="/existencias"><span class="action-kicker">Caducidad FEFO</span><strong>${expiring.length} lotes en alerta</strong><small>${expiring.filter(r => r.expired).length} vencidos · 30 días</small></a>
      <a class="action-card" href="/almacenes"><span class="action-kicker">Almacén y Picking</span><strong>${openPicks.length} pedidos abiertos</strong><small>Preparación y surtido FEFO</small></a>
      <a class="action-card" href="/conteos"><span class="action-kicker">Conteos cíclicos</span><strong>${dueCounts.length} conteos vencidos</strong><small>Conciliación física programada</small></a>
    </div></section>`;

  return `<div class="stats">${stats.map(([caption, value, symbol, tone]) => `<div class="stat"><div class="stat-top"><span class="stat-label">${caption}</span><span class="stat-icon ${tone}" aria-hidden="true">${iconSvg(symbol, 18)}</span></div>
    <strong class="num">${value}</strong></div>`).join('')}</div>
    ${taskStrip}
    <div class="split dashboard">${panel('Alertas de inventario', table(['Producto', 'Señal', 'Existencias', 'Sugerido'],
    attention.map(row => [`<strong>${e(row.sku)}</strong><small>${e(row.name)}</small>`, row.risk ? badge('Riesgo', 'danger') : row.overdue ? badge('Compra vencida', 'warn') : badge('Bajo', 'warn'), `<span class="num">${quantity(row.stock)}</span>`, `<span class="num">${quantity(row.suggestion)}</span>`]),
    'No hay alertas de inventario.'), link('/analisis', 'Ver análisis', 'text-link'))}
    ${panel('Demanda observada', chart(rows))}</div>
    ${panel('Actividad reciente', historyTable(all(db, 'SELECT * FROM history ORDER BY id DESC LIMIT 8')), link('/movimientos', 'Ver historial', 'text-link'))}`;
}

function historyTable(rows) {
  return table(['Movimiento', 'Producto', 'Ubicación', 'Cambio', 'Saldo', 'Fecha UTC', 'Motivo / referencia'],
    rows.map(row => [`${e(actionLabels[row.action] ?? row.action)}<small class="meta-row"><span>#${row.operation}</span><span>${e(row.actor)}</span></small>`, e(row.sku), e(row.place),
      `<span class="num ${row.delta > 0 ? 'delta-pos' : row.delta < 0 ? 'delta-neg' : ''}">${row.delta > 0 ? `+${quantity(row.delta)}` : quantity(row.delta)}</span>`,
      `<span class="num">${quantity(row.balance)}</span>`, `<span class="num">${date(row.at)}</span>`,
      `${e(row.note)}${row.order_id ? `<small>OC-${row.order_id}</small>` : ''}`]));
}

function portfolioPage(db, q, products, locations) {
  let portfolio, error;
  const selected = new Set(q.getAll('sku'));
  const money = cents => `${number(cents / 100n)}.${String(cents % 100n).padStart(2, '0')}`;
  if (q.has('budgetA') || q.has('budgetB')) {
    try { portfolio = loadPortfolio(db, q, products, locations); }
    catch (failure) {
      if (!(failure instanceof InputError)) throw failure;
      error = failure.message;
    }
  }
  const setup = panel('Compra conjunta', `<form class="form-grid" method="get" action="/planificacion">
    ${hidden('modo', 'conjunta')}
    ${select('Ubicación', 'location', locations, q.get('location'))}
    <label>Productos <small>(2 a ${portfolioLimit})</small><select name="sku" multiple required size="6" aria-describedby="joint-products-help">
      ${products.map(([id, description]) => `<option value="${e(id)}"${selected.has(String(id)) ? ' selected' : ''}>${e(description)}</option>`).join('')}
    </select><small id="joint-products-help">En escritorio, usa Ctrl o ⌘ para marcar productos separados.</small></label>
    ${field('Presupuesto A', 'budgetA', q.get('budgetA'), 'required maxlength="12" inputmode="decimal"')}
    ${field('Presupuesto B', 'budgetB', q.get('budgetB'), 'required maxlength="12" inputmode="decimal"')}
    ${field('Demanda relativa (%)', 'demand', q.get('demand') ?? 100, 'required type="number" min="0" max="300"')}
    <div class="form-actions">${button('Comparar presupuestos')}</div></form>
    <p class="muted note">Usa la moneda del catálogo. Se comparan lotes completos al costo de referencia, con el plazo de cada producto y 14 días de cobertura tras la entrega. La simulación es de solo lectura.</p>
    ${error ? `<p class="notice error" role="alert" tabindex="-1">${e(error)}</p>` : ''}`,
    link('/planificacion', 'Escenario por producto', 'text-link'));
  if (!portfolio) return setup;
  const { rows, scenarios } = portfolio;
  const summary = table(['Escenario', 'Presupuesto', 'Método', 'SKU en riesgo incluidos', 'Propuestas incluidas', 'Costo', 'Disponible'],
    scenarios.flatMap(({ budget, simple, exact }, index) => [[simple, 'Por fecha de faltante'], [exact, 'Selección exacta']]
      .map(([result, method]) => [index === 0 ? 'A' : 'B', money(budget), method, result.risks, result.ids.length, money(result.cost), money(budget - result.cost)])));
  const resultCell = (row, result) => row.quantity === 0 ? 'Sin propuesta' : row.cost === null ? 'Sin costo de referencia'
    : result.ids.includes(row.id) ? 'Incluido' : 'Fuera de la selección';
  const details = table(['Producto', 'Lote propuesto', 'Costo del lote', 'Plazo y llegada', 'Proyección sin compra nueva', 'A por fecha', 'A exacta', 'B por fecha', 'B exacta'],
    rows.map(row => [e(row.sku), `${quantity(row.quantity)} ${e(row.unit)}`, row.cost === null ? '—' : money(row.cost),
      `${row.lead} días${row.leadEstimated ? ' (supuesto)' : ''}<small>${row.due}</small>`,
      row.rate === null ? 'Historial insuficiente' : `${row.shortage ? 'Faltante: ' + row.shortage + (row.atRisk ? ' (antes de la llegada)' : '') : 'Sin faltante proyectado'}
        <small>Consumo diario: ${quantity(row.rate)} ${e(row.unit)}</small><small>Saldo al llegar: ${quantity(row.arrivalStock)} ${e(row.unit)}</small>`,
      ...scenarios.flatMap(({ simple, exact }) => [resultCell(row, simple), resultCell(row, exact)])]));
  return setup + panel('Comparación de presupuestos', `${summary}
    <p class="muted note">La selección exacta maximiza los SKU con faltante antes de la llegada, luego el total de propuestas y finalmente elige el menor costo. Incluir un SKU en riesgo permite revisar su compra. Para atender un faltante anterior a la llegada hace falta una acción adicional.</p>
    <p class="muted note">El método por fecha intenta primero los SKU en riesgo y toma cada lote que cabe en el presupuesto, por orden de faltante.</p>
    ${details}`);
}

function planningPage(db, q, products, locations, editor) {
  if (q.get('modo') === 'conjunta') return portfolioPage(db, q, products, locations);
  const product = products.find(([id]) => String(id) === q.get('product'))?.[0];
  const location = q.get('location') || '0';
  const choices = [[0, 'Todas las ubicaciones'], ...locations];
  let plan, error;
  if ((q.has('product') && !product) || !choices.some(([id]) => String(id) === location)) {
    error = 'Selecciona un producto y una ubicación registrados.';
  } else if (product) {
    try { plan = loadPlan(db, product, Number(location), q); }
    catch (failure) {
      if (!(failure instanceof InputError)) throw failure;
      error = failure.message;
    }
  }
  const integerField = (caption, name, value, min, max) =>
    field(caption, name, q.get(name) ?? value, `type="number" min="${min}" max="${max}"`);
  const setup = panel('Supuestos del escenario', `<form class="form-grid" action="/planificacion" method="get">
    ${select('Producto', 'product', products, q.get('product'))}
    ${select('Ubicación', 'location', choices, location)}
    ${integerField('Plazo (días, opcional)', 'lead', plan?.item.lead ?? '', 1, 365)}
    ${integerField('Demanda relativa (%)', 'demand', 100, 0, 300)}
    ${integerField('Cobertura tras la entrega (días)', 'coverage', 14, 1, 60)}
    ${integerField('Demora adicional de una nueva compra (días, opcional)', 'delay', '', 1, 30)}
    ${field('Capacidad de este producto (opcional)', 'capacity', q.get('capacity'), 'inputmode="decimal" placeholder="Sin límite" maxlength="13"')}
    <div class="form-actions inline">${button('Simular escenario')}${link('/planificacion', 'Restablecer', 'text-link')}</div>
    </form>${error ? `<p class="notice error" role="alert" tabindex="-1">${e(error)}</p>` :
      !plan ? '<p class="empty">Selecciona un producto para ver su demanda, recepciones y propuesta.</p>' : ''}`,
    link('/planificacion?modo=conjunta', 'Comparar compras conjuntas', 'text-link'));
  if (!plan) return setup;
  const { item, comparison } = plan;
  const unit = e(item.unit);
  const qty = value => `${quantity(value)} ${unit}`;
  const method = comparison.method === 'sba' ? 'Croston-SBA' : 'Media móvil de 28 días';
  const proposal = editor && plan.suggestion > 0 ? link('/compras?' + new URLSearchParams({
    nueva: '1', producto: item.id, cantidad: displayQty(plan.suggestion), proveedor: item.supplierId ?? '',
    ubicacion: location === '0' ? '' : location, entrega: plan.due
  }) + '#nueva', 'Revisar propuesta de compra', 'primary') : '';
  const alerts = [
    plan.rate === null && 'Menos de 28 días completos desde el primer movimiento del ámbito. Se usa el mínimo manual y solo se muestran recepciones; falta una estimación de consumo.',
    plan.rate !== null && comparison.activeDays === 0 && 'No hay salidas registradas en los últimos 28 días. Revisa faltantes y calidad del registro antes de interpretar el cero.',
    plan.shortage && `Faltante proyectado el ${plan.shortage} sin la compra propuesta.`,
    plan.shortageBeforeArrival && 'El faltante ocurriría antes de que llegue una compra nueva. Revisa adelantar una entrega o transferir existencias.',
    plan.overdue > 0 && `Recepciones vencidas: ${qty(plan.overdue)}. Quedan fuera de la proyección hasta actualizar su fecha.`,
    plan.requested > plan.suggestion && `La capacidad reduce la propuesta de ${qty(plan.requested)} a ${qty(plan.suggestion)}.`,
    plan.aboveCapacity && `La ocupación estimada al recibir excedería la capacidad el ${plan.aboveCapacity}.`
  ].filter(Boolean);
  const purchaseReason = plan.belowReorder
    ? 'La posición en plazo alcanza o queda por debajo del punto de reorden.'
    : plan.shortageBeforeArrival
      ? 'El calendario anticipa un faltante antes de la llegada, aunque la posición en plazo supere el punto de reorden.'
      : 'La posición en plazo supera el punto de reorden y el escenario carece de un faltante estimado antes de la llegada.';
  const facts = [
    ['Saldo actual', qty(plan.stock)], ['Recepciones en plazo', qty(plan.timely)],
    ['Punto de reorden', qty(plan.reorder)],
    ['Stock de seguridad', plan.safety === null ? 'Sin estimación' : qty(plan.safety)],
    ['Compra propuesta', qty(plan.suggestion)], ['Llegada estimada', plan.due]
  ];
  const summary = panel('Escenario — ' + e(item.sku), `<div class="meta-strip note"><span>${e(item.name)}</span><span class="badge neutral">${e(choices.find(([id]) => String(id) === location)[1])}</span></div>
    <dl class="facts">${facts.map(([caption, value]) => `<div><dt>${caption}</dt><dd class="num">${value}</dd></div>`).join('')}</dl>
    ${alerts.length ? `<ul class="plan-alerts">${alerts.map(alert => `<li>${alert}</li>`).join('')}</ul>` : ''}
    <details><summary>Cómo se calcula la compra</summary>
      <p>${purchaseReason}</p>
      <p>La posición en plazo suma el saldo actual y las recepciones en plazo. Posición ${qty(plan.position)}, objetivo ${qty(plan.target)} y necesidad antes del límite de capacidad ${qty(plan.requested)}.</p>
      <p>El stock de seguridad estima un margen a partir de la variación de las salidas de los últimos 28 días, el ajuste de demanda y el plazo fijo. El punto de reorden combina el consumo durante el plazo y ese margen, con el mínimo manual como piso.</p>
    </details>
    ${item.leadEstimated && !q.get('lead') ? '<p class="muted note">Plazo supuesto de 7 días.</p>' : ''}`, proposal);
  const shown = plan.timeline.slice(0, 28);
  const max = Math.max(1, ...shown.map(row => Math.abs(row.close)));
  const projection = panel('Saldo proyectado sin compra nueva', `<p class="muted note">Primeros ${shown.length} días en UTC. Las recepciones se aplican al inicio del día y las barras rojas representan faltantes acumulados.</p>
    <div class="chart projection-chart" role="img" aria-label="Saldo diario proyectado. Los valores exactos se muestran en la tabla.">
    ${shown.map(row => `<span class="${row.close < 0 ? 'deficit' : ''}" title="${row.date} — ${qty(row.close)}">
      <meter min="0" max="${max}" value="${Math.abs(row.close)}">${qty(row.close)}</meter></span>`).join('')}</div>
    <div class="chart-axis"><span>${shown[0].date}</span><span>${shown.at(-1).date}</span></div>
    <details><summary>Ver calendario completo (${plan.timeline.length} días)</summary>
    ${table(['Fecha UTC', 'Llegada programada', 'Saldo al cierre'], plan.timeline.map(row => [row.date, qty(row.incoming), qty(row.close)]))}
    </details>`);
  const scores = panel('Comparación histórica', `<div class="meta-strip note">
      <span class="badge neutral">${comparison.days} días completos</span>
      <span class="badge neutral">${comparison.activeDays} con salida (28 d)</span>
      <span class="badge neutral">${comparison.origins} orígenes evaluados</span>
      <span class="badge neutral">Horizonte ${comparison.horizon} días</span>
    </div>
    <p><strong>Método del escenario:</strong> ${plan.rate === null ? 'Mínimo manual' : `${method} (${qty(plan.rate)} por día)`}</p>
    ${plan.rate !== null && !comparison.average ? '<p class="muted note">Hay historial para estimar la media. Hacen falta al menos ocho orígenes completos para mostrar el error histórico.</p>' : ''}
    ${table(['Método', 'Error absoluto medio', 'Sesgo medio'], [['Media móvil de 28 días', comparison.average], ['Croston-SBA', comparison.sba]]
      .map(([name, score]) => [name, score ? qty(score.mae) : 'Sin evaluación', score ? qty(score.bias) : 'Sin evaluación']))}
    <p class="muted note">Cada pronóstico histórico usa solo los días anteriores a su origen. Los errores se miden en demanda acumulada del horizonte antes del ajuste del escenario. Sesgo positivo indica sobreestimación. La validación retrospectiva orienta la elección del método.</p>`);
  const sensitivity = plan.sensitivity ? panel('Sensibilidad a una demora', `
    <p class="muted note">Se conserva la tasa del escenario y el calendario de pedidos abiertos. Se compara el faltante antes de la llegada de una compra nueva. El cálculo usa salidas registradas, que pueden subestimar la demanda durante un desabasto.</p>
    ${table(['Escenario', 'Llegada', 'Primer faltante anterior', 'Mayor déficit al cierre'],
      plan.sensitivity.map((row, index) => [index ? 'Con demora' : 'Nominal', row.due,
        row.peakDeficit === null ? 'Historial insuficiente' : row.firstShortage ?? 'Sin faltante proyectado',
        row.peakDeficit === null ? 'Sin estimación' : qty(row.peakDeficit)]))}
  `) : '';
  return setup + summary + sensitivity + projection + scores;
}

export function page(db, user, requestUrl, csrf, options = {}) {
  const path = requestUrl.pathname;
  const q = requestUrl.searchParams;
  const admin = user.role === 'admin';
  const editor = user.role !== 'reader';
  const current = nav.find(([url]) => url === path);
  const title = current?.[1] ?? 'Página no encontrada';
  const productList = () => all(db, productsQuery + ' ORDER BY sku');
  const placeList = () => all(db, locationsQuery + ' ORDER BY place');
  const productChoices = () => productList().map(row => [row.id, `${row.sku} — ${row.name} (${row.unit_name})`]);
  const places = () => choice(placeList(), 'place');
  const saved = options.values ?? {};
  const draft = action => options.action === action ? saved : {};
  const form = (action, content, submit, extra = '') => `<form method="post" action="/${action}" class="form-grid" ${extra}>
    ${hidden('csrf', csrf)}${hidden('request', draft(action).request ?? key())}${hidden('back', path)}${content}
    ${submit ? `<div class="form-actions">${button(submit)}</div>` : ''}</form>`;
  let content = '<p>Selecciona una sección del menú.</p>';
  if (path === '/') content = dashboard(db);
  if (path === '/alertas') content = alertsCenterPage(db, q, editor);
  if (path === '/reposicion') content = replenishmentInboxPage(db, q, places(), editor, form);
  if (path === '/almacenes') content = warehousePage(db, q, productChoices(), places(), editor, form, draft('pick-create'));
  if (path === '/proveedores') content = suppliersPage(db, q, productChoices(), admin, form, draft('supplier-product'));
  if (path === '/pronostico') content = forecastPage(db, q, places());
  if (path === '/simulacion') content = simulatorPage(db, q, places());

  if (path === '/catalogo') {
    const search = (q.get('q') ?? '').toLocaleLowerCase('es');
    const items = productList().filter(row => [row.name, row.sku, row.barcode, row.category_name].some(value => value?.toLocaleLowerCase('es').includes(search)));
    const paged = paginate(items, q.get('page'), 50);
    content = panel('Productos', `<form class="filters">${field('Buscar SKU, nombre, categoría o código', 'q', q.get('q'), 'maxlength="120"')}${button('Buscar', 'secondary')}</form>` +
      table(['SKU', 'Producto', 'Categoría', 'Unidad', 'Trazabilidad', 'Proveedor', 'Mínimo', 'Código de barras'], paged.slice.map(row => [
        admin ? link('/catalogo?producto=' + row.id, e(row.sku), 'text-link') : e(row.sku), e(row.name), e(row.category_name), e(row.unit_name),
        row.tracking_mode && row.tracking_mode !== 'none' ? badge(`${row.tracking_mode.toUpperCase()} · ${row.allocation_policy}`, 'good') : '<span class="muted">Estándar</span>',
        e(row.supplier_name ?? '—'),
        `<span class="num">${quantity(row.minimum)}</span>`, e(row.barcode ?? '—')])) + pager('/catalogo', q, paged), admin ? link('/catalogo?producto=nuevo#producto', 'Nuevo producto', 'primary') : '');
    if (admin && (q.has('producto') || options.action === 'product')) {
      const item = one(db, 'SELECT * FROM products WHERE id=?', Number(q.get('producto')) || 0) ?? {};
      const input = { ...item, cost: item.cost == null ? '0' : item.cost / 100, minimum: item.minimum == null ? '0' : displayQty(item.minimum), ...draft('product') };
      content += `<div id="producto">${panel(input.id ? 'Editar producto' : 'Nuevo producto', form('product',
        hidden('id', input.id) + field('SKU', 'sku', input.sku, 'required maxlength="64"') + field('Nombre', 'name', input.name, 'required maxlength="120"') +
        select('Categoría', 'category', choice(all(db, 'SELECT * FROM categories ORDER BY name')), input.category) +
        select('Unidad', 'unit', choice(all(db, 'SELECT * FROM units ORDER BY name')), input.unit) +
        select('Proveedor preferido', 'supplier', choice(all(db, 'SELECT * FROM suppliers ORDER BY name')), input.supplier, true) +
        field('Código de barras / GTIN', 'barcode', input.barcode, 'maxlength="64"') + field('Costo unitario', 'cost', input.cost, qtyAttrs) +
        field('Mínimo manual', 'minimum', input.minimum, qtyAttrs) +
        select('Modo de trazabilidad', 'tracking_mode', [['none', 'Estándar (sin lote/serie)'], ['lot', 'Por lote y vencimiento'], ['serial', 'Por número de serie']], input.tracking_mode ?? 'none') +
        select('Política de salida', 'allocation_policy', [['FIFO', 'FIFO (primero en entrar)'], ['FEFO', 'FEFO (primero en vencer)']], input.allocation_policy ?? 'FIFO') +
        field('Vida útil en días (opcional)', 'shelf_life_days', input.shelf_life_days ?? '', 'type="number" min="1" max="3650"') +
        select('Prioridad de SKU', 'priority', [['critical', 'Crítica'], ['high', 'Alta'], ['normal', 'Normal'], ['low', 'Baja']], input.priority ?? 'normal') +
        field('Nivel de servicio (0.50–0.999)', 'service_level', input.service_level ?? '0.95', 'inputmode="decimal"') +
        field('Unidades de almacenamiento por u.', 'storage_units', input.storage_units ?? '1', 'inputmode="decimal"'), 'Guardar producto'))}</div>`;
    }
    if (admin) {
      for (const [kind, name] of Object.entries({ categories: 'Categorías', units: 'Unidades de medida', suppliers: 'Proveedores', warehouses: 'Almacenes', locations: 'Ubicaciones' })) {
        const rows = kind === 'locations' ? placeList() : all(db, `SELECT * FROM ${kind} ORDER BY name`);
        const edit = rows.find(row => String(row.id) === q.get(kind));
        const input = draft('master').kind === kind ? draft('master') : edit ?? {};
        content += `<details class="panel" id="${kind}" ${(q.has(kind) || input.kind) ? 'open' : ''}><summary>${name} <span class="summary-count">${rows.length}</span></summary>
        ${table(['Nombre', ...(kind === 'suppliers' ? ['Plazo ± σ', 'Moneda'] : []), ...(kind === 'locations' ? ['Posición', 'Tipo'] : [])], rows.map(row => [
          link(`/catalogo?${kind}=${row.id}#${kind}`, e(row.place ?? row.name), 'text-link'),
          ...(kind === 'suppliers' ? [`${row.lead} d${row.lead_std_days ? ` ± ${row.lead_std_days} d` : ''}`, e(row.currency || 'MXN')] : []),
          ...(kind === 'locations' ? [e([row.zone, row.aisle, row.rack, row.position].filter(Boolean).join('-') || '—'), e(row.location_type || 'storage')] : [])
        ]))}
        ${form('master', hidden('kind', kind) + hidden('id', input.id) + field('Nombre', 'name', input.name, 'required maxlength="120"') +
          (kind === 'suppliers' ? field('Plazo en días', 'lead', input.lead ?? 7, 'required type="number" min="1" max="365"') +
            field('Variabilidad del plazo σ (días)', 'lead_std_days', input.lead_std_days ?? 0, 'inputmode="decimal"') +
            field('Moneda (ISO 3)', 'currency', input.currency ?? 'MXN', 'maxlength="3"') +
            field('Días de pedido (1=Lun..7=Dom)', 'order_days', input.order_days ?? '1,2,3,4,5', 'maxlength="20"') +
            field('Días de entrega (1=Lun..7=Dom)', 'delivery_days', input.delivery_days ?? '1,2,3,4,5', 'maxlength="20"') +
            field('Condiciones de pago', 'payment_terms', input.payment_terms ?? '', 'maxlength="120"') : '') +
          (kind === 'locations' ? select('Almacén', 'warehouse', choice(all(db, 'SELECT * FROM warehouses ORDER BY name')), input.warehouse) +
            field('Zona', 'zone', input.zone ?? '', 'maxlength="40"') +
            field('Pasillo', 'aisle', input.aisle ?? '', 'maxlength="24"') +
            field('Estante / Rack', 'rack', input.rack ?? '', 'maxlength="24"') +
            field('Posición', 'position', input.position ?? '', 'maxlength="24"') +
            select('Tipo de ubicación', 'location_type', [['storage', 'Almacenaje'], ['receiving', 'Recepción'], ['picking', 'Picking'], ['staging', 'Preparación'], ['quarantine', 'Cuarentena']], input.location_type ?? 'storage') +
            field('Capacidad máxima (opcional)', 'capacity', input.capacity != null ? displayQty(input.capacity) : '', 'inputmode="decimal" placeholder="Sin límite"') : ''),
          input.id ? 'Guardar cambios' : 'Agregar')}</details>`;
      }
    }
  }
  if (path === '/existencias') {
    const search = (q.get('q') ?? '').toLocaleLowerCase('es');
    const rows = stockRows(db).filter(row => (!q.get('location') || String(row.location) === q.get('location')) &&
      [row.sku, row.name, row.barcode].some(value => value?.toLocaleLowerCase('es').includes(search)));
    const paged = paginate(rows, q.get('page'), 50);
    content = panel('Saldo por ubicación', `<form class="filters">${field('Buscar SKU, nombre o código de barras', 'q', q.get('q'), 'maxlength="120"')}
      ${select('Ubicación', 'location', places(), q.get('location'), true)}${button('Filtrar', 'secondary')}</form>` +
      table(['SKU', 'Producto', 'Ubicación', 'Saldo', 'Unidad', 'Trazabilidad'], paged.slice.map(row => [
        e(row.sku), e(row.name), e(row.place), `<span class="num">${quantity(row.balance)}</span>`, e(row.unit),
        `<div class="inline">${link(`/movimientos?product=${row.product}&location=${row.location}#historial`, `Ver movimientos<span class="visually-hidden"> de ${e(row.sku)} en ${e(row.place)}</span>`, 'text-link')}
        ${link(`/existencias?trazabilidad=${row.product}#trazabilidad`, 'Lotes/Series', 'text-link')}</div>`
      ]),
      'Todavía no hay saldos para este filtro. Registra una entrada o recepción para crear existencias.') + pager('/existencias', q, paged), link('/export/stock', 'Descargar CSV', 'text-link')) +
      traceabilityPanels(db, q);
  }
  if (path === '/movimientos') {
    const input = {
      kind: q.get('kind') || 'in',
      product: q.get('product') || '',
      location: q.get('location') || '',
      lot_code: q.get('lot') || '',
      ...draft('move')
    };
    if (editor) content = panel('Registrar movimiento', scanBar('move') + form('move',
      select('Tipo de movimiento', 'kind', Object.entries(actionLabels).slice(0, 7), input.kind ?? 'in') +
      select('Producto', 'product', productChoices(), input.product) + select('Ubicación', 'location', places(), input.location) +
      select('Destino de transferencia', 'destination', places(), input.destination, true) +
      field('Cantidad', 'quantity', input.quantity, qtyAttrs) + field('Motivo o referencia', 'note', input.note, 'required maxlength="240"') +
      `<fieldset class="wide"><legend>Trazabilidad de lote / serie (opcional según producto; autocompletado por GS1-128)</legend><div class="form-grid">
        ${field('Código de lote', 'lot_code', input.lot_code, 'maxlength="64" placeholder="Ej. LOTE-26A"')}
        ${field('Fecha de fabricación', 'mfg_date', input.mfg_date, 'type="date"')}
        ${field('Fecha de vencimiento', 'expiry_date', input.expiry_date, 'type="date"')}
        ${field('Números de serie (separados por coma)', 'serial_codes', input.serial_codes, 'maxlength="400" placeholder="SN-001, SN-002"')}
      </div></fieldset>`,
      'Registrar movimiento', 'data-movement'));
    else content = '';
    const scope = historyScope(q);
    const cursor = Number(q.get('before'));
    const before = Number.isSafeInteger(cursor) && cursor > 0 ? cursor : null;
    const history = historyRows(db, scope, { before });
    const next = new URLSearchParams(scope);
    if (history.length > 50) next.set('before', history[49].id);
    content += `<div id="historial" tabindex="-1">${panel('Historial de movimientos', `<form class="filters" action="/movimientos#historial">
      ${select('Producto', 'product', productChoices(), q.get('product'), true)}
      ${select('Ubicación', 'location', places(), q.get('location'), true)}
      ${select('Movimiento', 'kind', Object.entries(actionLabels).slice(0, 9), q.get('kind'), true)}
      ${field('Desde (UTC)', 'from', q.get('from'), 'type="date"')}${field('Hasta (UTC)', 'to', q.get('to'), 'type="date"')}
      ${button('Filtrar', 'secondary')}${scope.size ? link('/movimientos#historial', 'Limpiar filtros', 'text-link') : ''}</form>
      ${historyTable(history.slice(0, 50))}
      <div class="inline">${before ? link('/movimientos?' + scope + '#historial', 'Ver más recientes', 'text-link pagination') : ''}
      ${history.length > 50 ? link('/movimientos?' + next + '#historial', 'Ver anteriores', 'text-link pagination') : ''}</div>`,
      link('/export/history' + (scope.size ? '?' + scope : ''), scope.size ? 'Descargar CSV filtrado' : 'Descargar CSV', 'text-link'))}</div>`;
  }
  if (path === '/conteos') {
    const batchMode = q.get('modo') === 'lote' || options.action === 'batch-count';
    let topPanel = '';
    if (editor && batchMode) {
      const batchInput = draft('batch-count');
      const location = Number(q.get('location') ?? batchInput.location);
      const hideZero = q.get('hideZero') === '1';
      const place = places().find(([id]) => id === location)?.[1];
      const sheet = place ? locationCountSheet(db, location, q.get('q') ?? '', hideZero, 50) : [];
      const draftQty = new Map((batchInput.counts ?? []).map(item => [String(item.product), item.quantity]));
      topPanel = panel('Conteo cíclico por ubicación', `<form class="filters" method="get" action="/conteos">
        ${hidden('modo', 'lote')}
        ${select('Ubicación', 'location', places(), location)}
        ${field('Filtrar SKU, nombre o código', 'q', q.get('q'), 'maxlength="120"')}
        <label class="checkbox"><input type="checkbox" name="hideZero" value="1"${hideZero ? ' checked' : ''}> Ocultar saldos en cero</label>
        ${button('Cargar hoja', 'secondary')}</form>` +
        (place ? (sheet.length ? `<p class="notice">Hoja abierta para <strong>${e(place)}</strong> (${sheet.length} productos). Captura solo las cantidades contadas; las filas vacías se omiten.</p>` +
          form('batch-count', hidden('location', location) +
            `<div class="wide">${table(['SKU', 'Producto', 'Trazabilidad', 'Registrado', 'Cantidad contada'], sheet.map(row => [
              e(row.sku), `${e(row.name)}<small>${e(row.unit)}</small>`,
              row.tracking_mode && row.tracking_mode !== 'none'
                ? `${badge(`${row.tracking_mode.toUpperCase()} · ${row.allocation_policy}`, 'warn')}<small>${link(`/conteos?product=${row.id}&location=${location}`, 'Conteo por lote', 'text-link')}</small>`
                : '<span class="muted">Estándar</span>',
              `<span class="num">${quantity(row.balance)}</span>`,
              `${hidden('count_product', row.id)}${hidden('count_version', row.version)}<input type="text" name="count_qty" value="${e(options.status === 409 ? '' : (draftQty.get(String(row.id)) ?? ''))}" inputmode="decimal" placeholder="Omitir" aria-label="Cantidad contada de ${e(row.sku)}" class="qty-input">`
            ]))}</div>` +
            field('Motivo o referencia', 'note', batchInput.note, 'required maxlength="240"'),
            'Conciliar lote') : '<p class="empty">No hay productos para este filtro en la ubicación seleccionada.</p>') :
          '<p class="empty">Selecciona una ubicación para abrir su hoja de conteo cíclico.</p>'),
        link('/conteos', 'Conteo individual', 'text-link'));
    } else if (editor) {
      const input = draft('move');
      const product = Number(q.get('product') ?? input.product);
      const location = Number(q.get('location') ?? input.location);
      const selected = productChoices().find(([id]) => id === product)?.[1];
      const place = places().find(([id]) => id === location)?.[1];
      const stock = selected && place ? balance(db, product, location) : null;
      topPanel = panel('Conciliar conteo físico', scanBar() + `<form class="filters">
        ${select('Producto', 'product', productChoices(), product)}${select('Ubicación', 'location', places(), location)}${button('Consultar saldo', 'secondary')}</form>
        ${stock ? `<p class="notice">Saldo registrado para ${e(selected)} en ${e(place)}: <strong class="num">${quantity(stock.balance)}</strong>.</p>` +
        form('move', hidden('kind', 'count') + hidden('product', product) + hidden('location', location) + hidden('version', stock.version) +
          field('Cantidad contada', 'quantity', options.status === 409 ? '' : input.quantity, qtyAttrs) + field('Motivo o referencia', 'note', input.note, 'required maxlength="240"'),
          'Conciliar inventario') : ''}`,
        link('/conteos?modo=lote', 'Conteo por ubicación', 'text-link'));
    }
    content = topPanel +
      cycleCountPoliciesPanel(db, q, places(), admin, form, draft('cycle-policy')) +
      panel('Conteos registrados', table(['Producto', 'Ubicación', 'Registrado', 'Contado', 'Diferencia', 'Fecha UTC', 'Responsable / motivo'],
      all(db, "SELECT * FROM history WHERE action='count' ORDER BY id DESC LIMIT 100").map(row =>
        [e(row.sku), e(row.place), `<span class="num">${quantity(row.prior)}</span>`, `<span class="num">${quantity(row.counted)}</span>`, `<span class="num">${quantity(row.delta)}</span>`, `<span class="num">${date(row.at)}</span>`, `${e(row.actor)}<small>${e(row.note)}</small>`])));
  }
  if (path === '/compras') {
    const selected = Number(q.get('orden') ?? options.order);
    const orders = all(db, `SELECT o.*,s.name AS supplier_name,p.place,
      EXISTS(SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND l.received<l.quantity) AS pending
      FROM orders o JOIN suppliers s ON s.id=o.supplier JOIN (${locationsQuery}) p ON p.id=o.location ORDER BY o.id DESC`);
    const state = row => row.closed ? badge('Cerrada') : row.pending ? badge('Pendiente', 'warn') : badge('Recibida', 'good');
    const order = orders.find(row => row.id === selected);
    content = panel('Órdenes de compra', table(['Orden', 'Proveedor', 'Destino', 'Fecha esperada', 'Moneda', 'Estado'],
      orders.filter(row => q.get('estado') !== 'pendiente' || (!row.closed && row.pending)).map(row => [
        link('/compras?orden=' + row.id + '#orden', 'OC-' + row.id, 'text-link'), e(row.supplier_name), e(row.place), `<span class="num">${e(row.due)}</span>`, badge(e(row.currency || 'MXN'), 'neutral'), state(row)
      ])), `<div class="inline">${q.get('estado') === 'pendiente' ? link('/compras', 'Todas', 'text-link') : link('/compras?estado=pendiente', 'Pendientes', 'text-link')}
      ${editor ? link('/compras?nueva=1#nueva', 'Nueva orden', 'primary') : ''}</div>`);
    if (editor && (q.has('nueva') || options.action === 'order')) {
      let prefillLines = null;
      if (q.get('reponer') === '1' && q.get('proveedor')) {
        const supId = Number(q.get('proveedor'));
        const locId = Number(q.get('ubicacion')) || 0;
        const suggested = analyze(db, locId).filter(row => row.supplierId === supId && row.suggestion > 0).slice(0, 100);
        if (suggested.length) prefillLines = suggested.map(row => ({ product: String(row.id), quantity: displayQty(row.suggestion) }));
      }
      const input = { supplier: q.get('proveedor'), location: q.get('ubicacion'), due: q.get('entrega'), ...draft('order') };
      const choices = productChoices();
      const line = item => `<div class="purchase-line">${select('Producto', 'item', choices, item?.product, true)}
        ${field('Cantidad solicitada', 'qty', item?.quantity, 'inputmode="decimal" placeholder="0.000"')}</div>`;
      content += `<div id="nueva">${panel('Nueva orden de compra', form('order',
        select('Proveedor', 'supplier', choice(all(db, 'SELECT * FROM suppliers ORDER BY name')), input.supplier) + select('Destino', 'location', places(), input.location) +
        field('Fecha esperada (opcional)', 'due', input.due, 'type="date"') + field('Referencia (opcional)', 'note', input.note, 'maxlength="240"') +
        `<fieldset class="wide"><legend>Productos solicitados</legend><div data-lines>${(input.lines ?? prefillLines ?? [{ product: q.get('producto'), quantity: q.get('cantidad') }, {}, {}]).map(line).join('')}</div>
        <template data-line>${line({})}</template><button type="button" class="secondary" data-add-line hidden>Agregar renglón</button></fieldset>`, 'Crear orden'))}</div>`;
    }
    if (order) {
      const lines = all(db, 'SELECT l.*,p.sku,p.name FROM order_lines l JOIN products p ON p.id=l.product WHERE l.order_id=? ORDER BY l.id', order.id);
      const recDraft = draft('receive');
      content += `<div id="orden">${panel(`OC-${order.id}`, `<div class="notice order-summary"><div class="meta-strip"><strong>${e(order.supplier_name)}</strong><span>${e(order.place)}</span><span class="badge neutral">Entrega ${e(order.due)}</span><span class="badge neutral">${e(order.currency || 'MXN')}</span></div>
      ${order.note ? `<p class="order-note">${e(order.note)}</p>` : ''}</div>` +
      table(['Producto', 'Solicitado', 'Recibido', 'Pendiente', 'Diferencias / rechazo'], lines.map(row => [
        `${e(row.sku)}<small>${e(row.name)}</small>`,
        `<span class="num">${quantity(row.quantity)}</span>`,
        `<span class="num">${quantity(row.received)}</span>`,
        `<span class="num">${quantity(row.quantity - row.received)}</span>`,
        row.rejected > 0 || row.discrepancy_note
          ? `<span class="num delta-neg">${quantity(row.rejected)}</span>${row.discrepancy_note ? `<small>${e(row.discrepancy_note)}</small>` : ''}`
          : '<span class="muted">—</span>'
      ])) +
      (editor && !order.closed && order.pending ? `<h3>Registrar recepción</h3>` + scanBar('receive') + form('receive', hidden('order', order.id) +
        select('Renglón', 'line', lines.filter(row => row.received < row.quantity).map(row => [row.id, `${row.sku} (pendiente ${quantity(row.quantity - row.received)})`]), recDraft.line) +
        field('Cantidad recibida', 'quantity', recDraft.quantity, qtyAttrs) + field('Referencia de entrega', 'note', recDraft.note, 'required maxlength="240"') +
        field('Código de lote (opcional / requerido si usa lote)', 'lot_code', recDraft.lot_code, 'maxlength="64"') +
        field('Fecha de fabricación (opcional)', 'mfg_date', recDraft.mfg_date, 'type="date"') +
        field('Fecha de vencimiento (opcional)', 'expiry_date', recDraft.expiry_date, 'type="date"') +
        field('Números de serie (coma, opcional)', 'serial_codes', recDraft.serial_codes, 'maxlength="400"') +
        field('Cantidad rechazada / diferencia (opcional)', 'rejected', recDraft.rejected ?? '', 'inputmode="decimal" placeholder="0.000"') +
        field('Nota de discrepancia (opcional)', 'discrepancy_note', recDraft.discrepancy_note, 'maxlength="240"'),
        'Registrar recepción') + `<details class="close-order"><summary>Cerrar saldo pendiente</summary>${form('close', hidden('id', order.id) +
          field('Motivo del cierre', 'note', draft('close').note, 'required maxlength="240"'), 'Cerrar orden')}</details>` : '') +
      (editor && lines.some(l => l.received > 0) ? `<details class="close-order"><summary>Registrar devolución a proveedor (OC-${order.id})</summary>${form('move',
        hidden('kind', 'return_out') + hidden('location', order.location) +
        select('Producto recibido a devolver', 'product', lines.filter(l => l.received > 0).map(l => [l.product, `${l.sku} — ${l.name} (recibido ${quantity(l.received)})`]), '') +
        field('Cantidad a devolver', 'quantity', '', qtyAttrs) +
        field('Motivo / referencia de devolución', 'note', `Devolución a proveedor OC-${order.id}`, 'required maxlength="240"') +
        field('Código de lote (si aplica)', 'lot_code', '', 'maxlength="64"'),
        'Registrar devolución')}</details>` : ''), state(order))}</div>`;
      content += panel('Recepciones de la orden', historyTable(all(db, 'SELECT * FROM history WHERE order_id=? ORDER BY id DESC', order.id)));
    }
  }
  if (path === '/analisis') {
    const locParam = Number(q.get('location')) || 0;
    const allRows = analyze(db, locParam);
    const search = (q.get('q') ?? '').toLocaleLowerCase('es');
    const signal = q.get('signal') ?? '';
    const matchesSignal = row => !signal || (signal === 'risk' && row.risk) || (signal === 'low' && row.low) ||
      (signal === 'suggestion' && row.suggestion > 0) || (signal === 'excess' && row.excess) ||
      (signal === 'slow' && row.slow) || (signal === 'stagnant' && row.stagnant);
    const filtered = allRows.filter(row => matchesSignal(row) && (!search || [row.sku, row.name, row.supplier].some(v => v?.toLocaleLowerCase('es').includes(search))));
    const paged = paginate(filtered, q.get('page'), 50);
    const status = row => [row.risk && badge('Riesgo', 'danger'), row.low && badge('Bajo', 'warn'), row.excess && badge('Exceso', 'warn'),
      row.stagnant && badge('Sin rotación'), row.slow && badge('Rotación baja'), row.days < 28 && badge('Historial corto')].filter(Boolean).join(' ') || badge('En rango', 'good');
    const signalChoices = [['risk', 'Riesgo de desabasto'], ['low', 'Existencia baja'], ['suggestion', 'Con compra sugerida'], ['excess', 'Exceso'], ['slow', 'Rotación baja'], ['stagnant', 'Sin rotación']];
    content = panel('Reabastecimiento y rotación', `<form class="filters">${field('Buscar SKU, producto o proveedor', 'q', q.get('q'), 'maxlength="120"')}${select('Ubicación', 'location', places(), q.get('location'), true)}${select('Señal', 'signal', signalChoices, signal, true)}${button('Aplicar', 'secondary')}</form>
      <p class="muted note">Demanda registrada en salidas. Rotación y ABC de hasta 90 días cerrados. La compra sugerida descuenta recepciones esperadas dentro del plazo.</p>` +
      table(['Producto', 'ABC', 'Señales', 'Saldo', 'Pendiente / vencido', 'Seguridad', 'Reorden', 'Rotación', 'Compra sugerida'], paged.slice.map(row => [
        link(`/analisis?location=${q.get('location') || ''}&product=${row.id}#detalle`, e(row.sku), 'text-link') + `<small>${e(row.name)}</small>`, row.abc, status(row),
        `<span class="num">${quantity(row.stock)}</span>`, `<span class="num">${quantity(row.pending)} / ${quantity(row.overdue)}</span>`, `<span class="num">${quantity(row.safety)}</span>`, `<span class="num">${quantity(row.reorder)}</span>`, `<span class="num">${number(row.turnover)}</span>`,
        `<strong class="num">${quantity(row.suggestion)}</strong> <small>${e(row.unit)}</small>`])) + pager('/analisis', q, paged), link('/export/analysis' + (q.get('location') ? '?location=' + encodeURIComponent(q.get('location')) : ''), 'Descargar CSV', 'text-link'));
    const groups = supplierReplenishmentGroups(allRows);
    const money = cents => `${number(cents / 100n)}.${String(cents % 100n).padStart(2, '0')}`;
    if (groups.length) {
      content += panel('Reabastecimiento consolidado por proveedor', table(['Proveedor', 'SKUs sugeridos', 'En riesgo', 'Costo estimado', 'Acción'],
        groups.map(group => [
          e(group.supplier), `<span class="num">${group.skuCount}</span>`,
          group.riskCount ? badge(String(group.riskCount), 'danger') : '<span class="num">0</span>',
          `<span class="num">${money(group.totalCostCents)}</span>`,
          editor ? link('/compras?' + new URLSearchParams({
            nueva: '1', proveedor: group.supplierId, ubicacion: q.get('location') ?? '', reponer: '1'
          }) + '#nueva', 'Preparar orden consolidada', 'secondary') : '—'
        ])));
    }
    const row = allRows.find(row => String(row.id) === q.get('product'));
    const requisition = row && editor && row.suggestion > 0 ? link('/compras?' + new URLSearchParams({
      nueva: '1', producto: row.id, cantidad: displayQty(row.suggestion), proveedor: row.supplierId ?? '', ubicacion: q.get('location') ?? ''
    }) + '#nueva', 'Preparar orden', 'primary') : '';
    if (row) content += `<div id="detalle">${panel('Cálculo — ' + e(row.sku), `<dl class="facts">
      <div><dt>Proveedor y plazo</dt><dd>${e(row.supplier ?? 'Sin proveedor preferido')}<small>${row.lead} días${row.leadEstimated ? ' (supuesto)' : ''}</small></dd></div>
      <div><dt>Demanda diaria observada</dt><dd class="num">${quantity(row.average)} ${e(row.unit)}<small>${row.days} días de historial disponible</small></dd></div>
      <div><dt>Saldo medio del periodo</dt><dd class="num">${quantity(row.averageStock)}</dd></div><div><dt>Recepción dentro del plazo</dt><dd class="num">${quantity(row.timely)}</dd></div>
      <div><dt>Nivel objetivo</dt><dd class="num">${quantity(row.target)}</dd></div><div><dt>Compra sugerida</dt><dd class="num">${quantity(row.suggestion)} ${e(row.unit)}</dd></div></dl>
      <p class="muted note">${row.days < 28 ? 'Con menos de 28 días completos se utiliza el mínimo manual.' :
        'Por debajo o al nivel de reorden, la sugerencia cubre la diferencia entre el objetivo y el saldo más recepciones a tiempo. El objetivo cubre el plazo de compra y 14 días adicionales.'}</p>`
      + chart([row]), `<div class="inline">${link('/planificacion?' + new URLSearchParams({ product: row.id, location: q.get('location') || '0' }), 'Simular escenario', 'secondary')}${requisition}</div>`)}</div>`;
  }
  if (path === '/planificacion') content = planningPage(db, q, productChoices(), places(), editor);
  if (path === '/datos') {
    content = panel('Reportes CSV', `<div class="download-list">${link('/export/stock', 'Existencias por ubicación', 'secondary')}${link('/export/history', 'Historial de movimientos', 'secondary')}
      ${link('/export/analysis', 'Reabastecimiento y rotación', 'secondary')}${link('/export/template', 'Plantilla de productos', 'secondary')}</div>`);
    if (admin) {
      const source = options.source ?? draft('import').csv ?? '';
      const preview = options.preview;
      content += panel('Importar productos', `<p class="muted note">Carga un CSV UTF-8 separado por comas o pega su contenido. Registra primero las categorías, unidades y proveedores que aparecen en el archivo.</p>` +
      form('import', `<label class="wide">Archivo CSV<input type="file" data-csv accept=".csv,text/csv"></label>${textArea('Contenido CSV', 'csv', source, 'required class="csv-input" spellcheck="false"')}`,
        'Validar archivo') + (preview ? `<section class="preview"><h3>Resultado de la validación</h3>
          <div class="meta-strip note"><span class="badge good">${preview.rows.length} válidos</span><span class="badge ${preview.errors.length ? 'danger' : 'neutral'}">${preview.errors.length} con errores</span></div>
          ${preview.errors.length ? `<ul class="notice error">${preview.errors.map(error => `<li>${e(error)}</li>`).join('')}</ul>` :
            table(['SKU', 'Producto', 'Categoría', 'Unidad', 'Proveedor'], preview.rows.slice(0, 10).map(row => [
              e(row.sku), e(row.name), e(row.categoryName), e(row.unitName), e(row.supplierName || '—')
            ])) +
            form('import', hidden('csv', source) + hidden('confirm', options.confirm), 'Confirmar importación')}
          </section>` : ''));
    }
    content += integrationsPanels(db, admin, editor, form, options);
  }
  if (path === '/configuracion') {
    const sys = options.systemStatus ?? {};
    const journal = one(db, 'PRAGMA journal_mode')?.journal_mode ?? 'desconocido';
    const foreignKeys = one(db, 'PRAGMA foreign_keys')?.foreign_keys === 1;
    const counts = {
      users: one(db, 'SELECT COUNT(*) AS count FROM users').count,
      products: one(db, 'SELECT COUNT(*) AS count FROM products').count,
      locations: one(db, 'SELECT COUNT(*) AS count FROM locations').count,
      orders: one(db, 'SELECT COUNT(*) AS count FROM orders').count,
      ledger: one(db, 'SELECT COUNT(*) AS count FROM ledger').count,
      lots: one(db, 'SELECT COUNT(*) AS count FROM lots').count
    };
    let checkNotice = '';
    if (admin && q.get('verificar') === '1') {
      try {
        validate(db);
        checkNotice = `<p class="notice success" role="status">Integridad verificada: esquema v${SCHEMA_VERSION}, claves foráneas, saldos acumulados, lotes, recepciones y transferencias están conciliados.</p>`;
      } catch (err) {
        checkNotice = `<p class="notice error" role="alert" tabindex="-1">${e(err.message)}</p>`;
      }
    }
    const dbBadge = sys.dbOk !== false ? badge('Conectada y operativa', 'good') : badge('Requiere atención', 'danger');
    const nodeBadge = sys.nodeCompatible ? badge('Node 24 compatible', 'good') : badge('Fuera de rango Node 24', 'warn');
    const remoteBadge = sys.remoteEnabled ? badge('Activo vía Cloudflare HTTPS', 'good') : badge('Desactivado (solo loopback)', 'neutral');
    content = checkNotice + panel('Estado de la base de datos', `<dl class="facts">
      <div><dt>Motor y modo</dt><dd>SQLite integrado (node:sqlite)<small>Diario ${e(String(journal).toUpperCase())} / Claves foráneas ${foreignKeys ? 'ON' : 'OFF'}</small></dd></div>
      <div><dt>Versión del esquema</dt><dd class="num">v${e(sys.schemaVersion ?? SCHEMA_VERSION)}</dd></div>
      <div><dt>Productos y ubicaciones</dt><dd class="num">${counts.products} productos<small>${counts.locations} ubicaciones · ${counts.lots} lotes</small></dd></div>
      <div><dt>Libro y operaciones</dt><dd class="num">${counts.ledger} asientos<small>${counts.orders} órdenes de compra</small></dd></div>
      <div><dt>Cuentas registradas</dt><dd class="num">${counts.users}</dd></div>
    </dl>
    <p class="muted note">InventoryOps utiliza una base SQLite local con libro inmutable; no requiere servidor externo. Para cambiar de archivo SQLite o crear/verificar respaldos con huella SHA-256, usa el menú de bandeja de Windows: <strong>Base de datos y respaldos...</strong></p>`,
    `<div class="inline">${dbBadge}${admin ? link('/configuracion?verificar=1', 'Verificar integridad', 'secondary') : ''}</div>`);

    content += panel('Servicio, runtime y acceso', `<dl class="facts">
      <div><dt>Aplicación</dt><dd>InventoryOps v${e(sys.version ?? '')}</dd></div>
      <div><dt>Runtime Node.js</dt><dd class="num">${e(sys.node ?? process.version)}<small>${nodeBadge}</small></dd></div>
      <div><dt>Dirección local</dt><dd class="num">http://${e(sys.authority ?? '127.0.0.1')}</dd></div>
      <div><dt>Acceso remoto</dt><dd>${remoteBadge}${sys.remoteHost ? `<small>${e(sys.remoteHost)}</small>` : ''}</dd></div>
      <div><dt>Tiempo en ejecución</dt><dd class="num">${number(sys.uptimeSeconds ?? 0)} s</dd></div>
    </dl>
    <p class="muted note">El acceso remoto por Cloudflare Quick Tunnel permanece desactivado por defecto y requiere clave criptográfica de 256 bits más inicio de sesión normal. Adminístralo desde el menú de bandeja de Windows: <strong>Acceso remoto (Cloudflare)...</strong></p>`,
    link('/datos', 'Ir a importar y exportar', 'text-link'));
  }
  if (path === '/admin' && admin) {
    const users = all(db, 'SELECT id,name,role,active FROM users ORDER BY name');
    content = panel('Usuarios y permisos', table(['Usuario', 'Rol', 'Estado', 'Acciones'], users.map(row => [
      e(row.name), e(roleLabels[row.role]), row.active ? badge('Activo', 'good') : badge('Inactivo'),
      `${row.id === user.id ? '' : form('user-status', hidden('id', row.id) + hidden('active', row.active ? 0 : 1), row.active ? 'Desactivar' : 'Activar')}
      <details><summary>Cambiar contraseña</summary>${form('user-password', hidden('id', row.id) +
      '<label>Nueva contraseña<input type="password" name="password" required minlength="14" maxlength="128" autocomplete="new-password"></label>', 'Cambiar contraseña')}</details>`
    ])) + `<h3>Crear cuenta</h3>` + form('user', field('Usuario', 'name', draft('user').name, 'required maxlength="64" autocomplete="off"') +
      select('Rol', 'role', Object.entries(roleLabels), draft('user').role) +
      '<label>Contraseña inicial<input type="password" name="password" required minlength="14" maxlength="128" autocomplete="new-password"></label>', 'Crear cuenta'));
    content += panel('Auditoría', table(['Operación', 'Responsable', 'Fecha UTC', 'Motivo / referencia', 'Entidad'],
      all(db, 'SELECT o.*,u.name AS actor FROM operations o JOIN users u ON u.id=o.actor ORDER BY o.id DESC LIMIT 100').map(row =>
        [`<span class="meta-row"><strong class="num">#${row.id}</strong><span>${e(actionLabels[row.action] ?? row.action)}</span></span>`, e(row.actor), `<span class="num">${date(row.at)}</span>`, e(row.note), `<span class="num">${e(row.entity ?? '—')}</span>`])));
  }
  const intro = {
    '/': 'Supervisa existencias, abastecimiento y actividad reciente.',
    '/alertas': 'Centro unificado de triaje para desabastos, órdenes vencidas, lotes FEFO y conteos.',
    '/existencias': 'Consulta saldos trazables por ubicación, lotes FEFO/FIFO, vencimientos y series.',
    '/reposicion': 'Revisa recomendaciones explicables y autoriza órdenes de compra explícitamente.',
    '/compras': 'Gestiona órdenes, recepciones parciales, trazabilidad de entrada y diferencias.',
    '/almacenes': 'Administra posiciones físicas, capacidad y preparación de pedidos (picking).',
    '/proveedores': 'Compara proveedores por precio, MOQ, múltiplos, plazo y cumplimiento histórico.',
    '/conteos': 'Ejecuta conteos físicos, conciliación por lote y políticas de conteo cíclico.',
    '/movimientos': 'Registra operaciones auditables con escaneo GTIN/GS1-128 y trazabilidad.',
    '/pronostico': 'Evalúa métodos cronológicos sin fuga temporal, incertidumbre y variabilidad de plazo.',
    '/simulacion': 'Compara políticas de inventario con datos históricos o sintéticos identificados.',
    '/analisis': 'Consulta la demanda observada y prioriza las compras.',
    '/planificacion': 'Ajusta demanda, plazo y capacidad antes de revisar una compra.',
    '/catalogo': 'Gestiona productos, trazabilidad, unidades, proveedores y estructura de almacenes.',
    '/datos': 'Valida catálogos, ejecuta conectores externos y descarga reportes multiformato.',
    '/configuracion': 'Consulta el estado de la base de datos SQLite, runtime Node 24 y conectividad.',
    '/admin': 'Administra accesos y revisa operaciones registradas.'
  }[path];
  const alertCount = expiringLotsReport(db, { daysAhead: 30 }).length +
    cycleCountDueList(db).filter(d => d.overdue).length +
    listReplenishmentApprovals(db, { status: 'pending' }).length;
  return renderDocument(title, `<a class="skip" href="#main">Saltar al contenido</a><div class="shell">
    <aside class="sidebar"><div class="sidebar-head"><a class="brand" href="/">${brandMark}</a></div><nav aria-label="Principal">
    ${navGroups.map(g => {
      const visible = g.items.filter(([href]) => href !== '/admin' || admin);
      if (!visible.length) return '';
      return `<div class="nav-group"><span class="nav-group-label">${e(g.group)}</span>${visible.map(([href, name, item]) =>
        `<a href="${href}" ${path === href ? 'aria-current="page"' : ''}><span class="nav-icon" aria-hidden="true">${iconSvg(item, 17)}</span><span>${name}</span>${href === '/alertas' && alertCount > 0 ? `<span class="nav-pill" aria-label="${alertCount} alertas">${alertCount}</span>` : ''}</a>`
      ).join('')}</div>`;
    }).join('')}</nav>
    <div class="sidebar-foot">${themeControl()}<div class="account"><div class="avatar" aria-hidden="true">${e(user.name.slice(0, 2).toUpperCase())}</div>
    <div class="account-meta"><strong>${e(user.name)}</strong><small>${roleLabels[user.role]}</small></div>
    <form method="post" action="/logout">${hidden('csrf', csrf)}<button class="logout" title="Cerrar sesión" aria-label="Cerrar sesión">${iconSvg('logout', 17)}</button></form></div></div></aside>
    <main id="main"><header class="page-head"><div><h1>${title}</h1><p>${intro ?? ''}</p></div>
      <div class="head-actions">${path === '/' && editor ? link('/movimientos', 'Registrar movimiento', 'primary') : ''}</div></header>
    ${options.error ? `<p class="notice error" role="alert" tabindex="-1">${e(options.error)}</p>` : ''}
    ${q.has('guardado') ? '<p class="notice success" role="status">Operación guardada.</p>' : ''}
    ${content}</main></div>`);
}
