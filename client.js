'use strict';

// Theme management: auto (Windows/OS), light, or dark persisted in localStorage.
(() => {
  const storageKey = 'inventoryops-theme';
  const valid = new Set(['auto', 'light', 'dark']);
  let current = 'auto';
  try {
    const saved = localStorage.getItem(storageKey);
    if (valid.has(saved)) current = saved;
  } catch {}
  document.documentElement.dataset.theme = current;

  const applyTheme = mode => {
    const next = valid.has(mode) ? mode : 'auto';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(storageKey, next); } catch {}
    for (const select of document.querySelectorAll('[data-theme-select]')) {
      if (select.value !== next) select.value = next;
    }
  };

  for (const select of document.querySelectorAll('[data-theme-select]')) {
    select.value = current;
    select.addEventListener('change', () => applyTheme(select.value));
  }
})();

for (const form of document.querySelectorAll('[data-movement]')) {
  const destination = form.elements.destination;
  const update = () => {
    const transfer = form.elements.kind.value === 'transfer';
    destination.closest('label').hidden = !transfer;
    destination.required = transfer;
    destination.disabled = !transfer;
  };
  form.elements.kind.addEventListener('change', update);
  update();
}

const lines = document.querySelector('[data-lines]');
if (lines) {
  const template = document.querySelector('[data-line]');
  const button = document.querySelector('[data-add-line]');
  button.hidden = lines.children.length >= 100;
  button.addEventListener('click', () => {
    lines.append(template.content.cloneNode(true));
    lines.lastElementChild.querySelector('select').focus();
    if (lines.children.length >= 100) button.hidden = true;
  });
}

const file = document.querySelector('[data-csv]');
if (file) {
  const content = file.form.elements.csv;
  file.addEventListener('change', async () => {
    file.setCustomValidity('');
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > 175000) {
      file.setCustomValidity('Selecciona un CSV de hasta 175 KB.');
      file.reportValidity();
      return;
    }
    try {
      content.value = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
    } catch {
      file.setCustomValidity('Guarda el archivo en CSV UTF-8 e inténtalo de nuevo.');
      file.reportValidity();
    }
  });
}

for (const bar of document.querySelectorAll('[data-scan-bar]')) {
  const input = bar.querySelector('[data-scan-input]');
  const btn = bar.querySelector('[data-scan-btn]');
  const status = bar.querySelector('[data-scan-status]');
  const panel = bar.closest('section') ?? document;
  const form = panel.querySelector('form[data-movement], form.filters');
  const productSelect = form?.elements?.product;
  const locationSelect = form?.elements?.location;
  if (!input || !productSelect) continue;
  const lookup = async () => {
    const q = input.value.trim();
    if (!q) return;
    status.textContent = 'Buscando…';
    try {
      const params = new URLSearchParams({ q, limit: '5' });
      if (locationSelect?.value) params.set('location', locationSelect.value);
      const res = await fetch('/api/v1/lookup?' + params, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const payload = await res.json();
      const first = payload.data?.[0];
      if (!first) {
        status.textContent = 'Sin coincidencias.';
        return;
      }
      productSelect.value = String(first.id);
      const qty = first.balance / (payload.quantityScale || 1000);
      const extra = payload.data.length > 1 && !payload.exact ? ` (+${payload.data.length - 1})` : '';
      status.textContent = `${first.sku} · ${first.name} · Saldo: ${qty} ${first.unit}${extra}`;
      if (form.elements.quantity) {
        form.elements.quantity.focus();
      } else {
        productSelect.focus();
      }
    } catch {
      status.textContent = 'No se pudo consultar el catálogo.';
    }
  };
  btn?.addEventListener('click', lookup);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      lookup();
    }
  });
}

document.querySelector('[role="alert"][tabindex="-1"]')?.focus();
