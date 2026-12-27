const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const e = value => String(value ?? '').replace(/[&<>"']/g, char => escapeMap[char]);

const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 3 });
export const quantity = value => value == null ? '—' : format.format(value / 1000);
export const number = value => value == null ? '—' : format.format(value);
export const date = value => e(value?.replace('T', ' ').slice(0, 16));

export const hidden = (name, value) => `<input type="hidden" name="${name}" value="${e(value)}">`;
export const field = (labelText, name, value = '', attrs = 'required') =>
  `<label>${labelText}<input name="${name}" value="${e(value)}" ${attrs}></label>`;
export const select = (labelText, name, rows, value, optional = false) =>
  `<label>${labelText}<select name="${name}" ${optional ? '' : 'required'}>
  <option value="">${optional ? 'Sin seleccionar' : 'Seleccionar'}</option>
  ${rows.map(([id, description]) => `<option value="${e(id)}"${String(id) === String(value) ? ' selected' : ''}>${e(description)}</option>`).join('')}
  </select></label>`;
export const choice = (rows, labelKey = 'name') => rows.map(row => [row.id, row[labelKey]]);
export const textArea = (labelText, name, value = '', attrs = 'required') =>
  `<label>${labelText}<textarea name="${name}" ${attrs}>${e(value)}</textarea></label>`;
export const button = (labelText, style = '') => `<button class="${style}">${labelText}</button>`;
export const badge = (text, tone = 'neutral') => `<span class="badge ${tone}">${text}</span>`;
export const link = (href, text, style = '') => `<a class="${style}" href="${e(href)}">${text}</a>`;
export const panel = (title, content, trail = '') =>
  `<section class="panel"><header class="panel-title"><h2>${title}</h2>${trail}</header>${content}</section>`;

export const table = (heads, rows, empty = 'Todavía no hay registros.') => rows.length
  ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Tabla de ${e(heads[0].toLowerCase())}"><table><thead><tr>${heads.map(head => `<th scope="col">${head}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(columns => `<tr>${columns.map((cell, i) => i === 0 ? `<th scope="row">${cell}</th>` : `<td>${cell}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>`
  : `<p class="empty">${empty}</p>`;

const svgPaths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  box: '<path d="M12 2.8 4 7.2v9.6l8 4.4 8-4.4V7.2Z"/><path d="M4 7.2 12 11.6l8-4.4M12 11.6v9.6"/>',
  layers: '<path d="m12 3 9 4.8-9 4.8-9-4.8Z"/><path d="m3 12.6 9 4.8 9-4.8"/><path d="m3 17.2 9 4.8 9-4.8"/>',
  flow: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
  cart: '<path d="M3 5h2.4l2 10.2a1.4 1.4 0 0 0 1.4 1.1h8.8a1.4 1.4 0 0 0 1.3-1l1.7-6.8H6.2"/><circle cx="9.5" cy="20" r="1.2"/><circle cx="17.5" cy="20" r="1.2"/>',
  check: '<path d="M9 11.5 11.2 13.7 15.6 9.3"/><rect x="4" y="4" width="16" height="16" rx="3"/>',
  chart: '<path d="M4 19.5h16M7 16v-5M12 16V7M17 16v-8"/>',
  plan: '<path d="M4 17 10 11l4 3.5L20 7"/><path d="M15 7h5v5"/>',
  file: '<path d="M7 3.5h7l4.5 4.5V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7"/>',
  alert: '<path d="M12 4 3.5 19h17Z"/><path d="M12 10v4M12 16.8h.01"/>',
  value: '<circle cx="12" cy="12" r="8.5"/><path d="M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.5 0-2.5.8-2.5 2s.9 1.7 2.5 2 2.6.9 2.6 2.1-1.1 2.1-2.7 2.1c-1.2 0-2.2-.5-2.8-1.3M12 6.8v10.4"/>',
  logout: '<path d="M10 4.5H6a1.5 1.5 0 0 0-1.5 1.5v12A1.5 1.5 0 0 0 6 19.5h4"/><path d="M14.5 8.5 19 12l-4.5 3.5M19 12H9.5"/>',
  theme: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
  shield: '<path d="M12 3 5 6v5.5c0 4.6 3 8.4 7 9.5 4-1.1 7-4.9 7-9.5V6Z"/><path d="m9.5 12 1.8 1.8 3.6-3.8"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  warehouse: '<path d="M3 21V9l9-5 9 5v12"/><path d="M9 21v-8h6v8M9 17h6"/>',
  truck: '<rect x="1" y="4" width="14" height="12" rx="1.5"/><path d="M15 8h4l3 4v4h-7"/><circle cx="6" cy="18.5" r="2"/><circle cx="18" cy="18.5" r="2"/>',
  forecast: '<path d="M3 19h18"/><path d="M5 15l4-4 4 2 6-7"/><circle cx="19" cy="6" r="1.5"/>',
  sim: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="11" cy="18" r="2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>'
};

export const iconSvg = (name, size = 18) =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgPaths[name] ?? svgPaths.box}</svg>`;

export const brandMark =
  '<span class="brand-mark" aria-hidden="true">I<span>O</span></span><span class="brand-word">Inventory<strong>Ops</strong></span>';

export const themeControl = (compact = false) => `<div class="theme-control${compact ? ' compact' : ''}">
  <label class="theme-label lang-pill">
    <svg class="icon util-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 0 0 0 18M12 3a14.5 14.5 0 0 1 0 18"/></svg>
    <span class="visually-hidden" data-i18n="selector.language">Idioma</span>
    <select data-lang-select aria-label="Idioma de la interfaz" data-i18n-aria-label="selector.language.aria">
      <option value="es" data-i18n-ignore>Español</option>
      <option value="en" data-i18n-ignore>English</option>
    </select>
  </label>
  <div class="theme-segmented" role="group" aria-label="Tema visual" data-i18n-aria-label="selector.theme.aria" data-active-index="0">
    <span class="theme-segmented-indicator" aria-hidden="true"></span>
    <button type="button" class="theme-seg-btn" data-theme-option="auto" aria-pressed="true" title="Sistema" aria-label="Sistema">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>
    </button>
    <button type="button" class="theme-seg-btn" data-theme-option="light" aria-pressed="false" title="Claro" aria-label="Claro">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>
    </button>
    <button type="button" class="theme-seg-btn" data-theme-option="dark" aria-pressed="false" title="Oscuro" aria-label="Oscuro">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
    </button>
  </div>
  <select class="visually-hidden" data-theme-select tabindex="-1" aria-hidden="true">
    <option value="auto" data-i18n="theme.auto">Tema: Sistema</option>
    <option value="light" data-i18n="theme.light">Tema: Claro</option>
    <option value="dark" data-i18n="theme.dark">Tema: Oscuro</option>
  </select>
</div>`;

export function renderDocument(title, body, extraClass = '') {
  return `<!doctype html><html lang="es" data-theme="auto"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>${e(title)} — InventoryOps</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="stylesheet" href="/style.css">
    <script src="/theme-init.js"></script>
    <script src="/client.js" defer></script>
    <script src="/i18n.js" defer></script>
    </head><body${extraClass ? ` class="${e(extraClass)}"` : ''}>${body}</body></html>`;
}
