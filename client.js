'use strict';

// Theme management: auto (Windows/OS), light, or dark persisted in localStorage + local launcher config.
(() => {
  const storageKey = 'inventoryops-theme';
  const valid = new Set(['auto', 'light', 'dark']);
  const indexMap = { auto: 0, light: 1, dark: 2 };
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let current = 'auto';
  try {
    const saved = localStorage.getItem(storageKey);
    if (valid.has(saved)) current = saved;
  } catch {}

  const effectiveMode = mode => (mode === 'light' || mode === 'dark') ? mode : (media?.matches ? 'dark' : 'light');

  const syncThemeToServer = mode => {
    try {
      fetch('/__ui_preferences', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: mode }),
        keepalive: true
      }).catch(() => {});
    } catch {}
  };

  const applyDom = next => {
    current = next;
    document.documentElement.dataset.theme = next;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', next === 'auto' ? 'light dark' : next);
    for (const select of document.querySelectorAll('[data-theme-select]')) {
      if (select.value !== next) select.value = next;
    }
    for (const group of document.querySelectorAll('.theme-segmented')) {
      group.dataset.activeIndex = String(indexMap[next] ?? 0);
    }
    for (const btn of document.querySelectorAll('button[data-theme-option]')) {
      btn.setAttribute('aria-pressed', btn.dataset.themeOption === next ? 'true' : 'false');
    }
  };

  const applyTheme = (mode, persist = true, originEvent = null, originEl = null) => {
    const next = valid.has(mode) ? mode : 'auto';
    const prevEff = effectiveMode(current);
    const nextEff = effectiveMode(next);
    const canTransition =
      prevEff !== nextEff &&
      (originEvent || originEl) &&
      typeof document.startViewTransition === 'function' &&
      !(reducedMotion && reducedMotion.matches);

    if (canTransition) {
      let x = window.innerWidth / 2;
      let y = 36;
      if (originEvent && typeof originEvent.clientX === 'number' && originEvent.detail > 0) {
        x = originEvent.clientX;
        y = originEvent.clientY;
      } else if (originEl && typeof originEl.getBoundingClientRect === 'function') {
        const rect = originEl.getBoundingClientRect();
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      }
      const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      document.documentElement.classList.add('theme-transitioning');
      try {
        const vt = document.startViewTransition(() => applyDom(next));
        vt.ready.then(() => {
          document.documentElement.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`] },
            { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
          );
        }).catch(() => {});
        vt.finished.finally(() => document.documentElement.classList.remove('theme-transitioning'));
      } catch {
        document.documentElement.classList.remove('theme-transitioning');
        applyDom(next);
      }
    } else {
      applyDom(next);
    }

    if (persist) {
      try { localStorage.setItem(storageKey, next); } catch {}
      syncThemeToServer(next);
    }
  };

  applyDom(current);

  for (const select of document.querySelectorAll('[data-theme-select]')) {
    select.value = current;
    select.addEventListener('change', () => applyTheme(select.value, true, null, select));
  }
  for (const btn of document.querySelectorAll('button[data-theme-option]')) {
    btn.addEventListener('click', ev => applyTheme(btn.dataset.themeOption, true, ev, btn));
  }

  window.addEventListener('storage', ev => {
    if (ev.key === storageKey && valid.has(ev.newValue)) applyDom(ev.newValue);
  });

  // Reconcile with desktop launcher ui-preferences.json when localStorage is empty.
  try {
    if (!localStorage.getItem(storageKey)) {
      fetch('/__ui_preferences', { credentials: 'same-origin' })
        .then(res => res.ok ? res.json() : null)
        .then(prefs => {
          if (prefs?.theme && valid.has(prefs.theme)) applyDom(prefs.theme);
        })
        .catch(() => {});
    }
  } catch {}
})();

const tr = (key, fallback) => {
  const i18n = globalThis.InventoryOpsI18n;
  return i18n && typeof i18n.t === 'function' ? i18n.t(key, fallback) : fallback;
};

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
      file.setCustomValidity(tr('csv.max_size', 'Selecciona un CSV de hasta 175 KB.'));
      file.reportValidity();
      return;
    }
    try {
      content.value = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
    } catch {
      file.setCustomValidity(tr('csv.utf8', 'Guarda el archivo en CSV UTF-8 e inténtalo de nuevo.'));
      file.reportValidity();
    }
  });
}

for (const bar of document.querySelectorAll('[data-scan-bar]')) {
  const mode = bar.dataset.scanMode || 'move';
  const input = bar.querySelector('[data-scan-input]');
  const btn = bar.querySelector('[data-scan-btn]');
  const camBtn = bar.querySelector('[data-camera-scan-btn]');
  const status = bar.querySelector('[data-scan-status]');
  const panel = bar.closest('section') ?? document;
  const form = panel.querySelector('form[action="/receive"], form[data-movement], form.filters');
  const productSelect = form?.elements?.product;
  const lineSelect = form?.elements?.line;
  const locationSelect = form?.elements?.location;
  if (!input) continue;
  if (mode === 'move' && !productSelect) continue;
  const lookup = async () => {
    const q = input.value.trim();
    if (!q) return;
    status.textContent = tr('scan.searching', 'Buscando…');
    try {
      const params = new URLSearchParams({ code: q });
      if (locationSelect?.value) params.set('location', locationSelect.value);
      const res = await fetch('/api/v1/parse-barcode?' + params, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const payload = await res.json();
      const parsed = payload.parsed || {};
      const first = payload.data?.[0];

      const gs1Tags = [
        parsed.format === 'gs1-128' ? 'GS1-128' : null,
        parsed.sscc ? `SSCC ${parsed.sscc}${parsed.ssccValid ? '' : ' (?)'}` : null,
        parsed.lotCode ? `Lote ${parsed.lotCode}` : null,
        parsed.expiryDate ? `Vence ${parsed.expiryDate}` : null,
        parsed.serialCode ? `Serie ${parsed.serialCode}` : null
      ].filter(Boolean).join(' · ');

      // Mode 1: Pick order line scan (/almacenes)
      if (mode === 'pick') {
        const sku = first?.sku || q.toUpperCase();
        panel.querySelectorAll('.pick-row-match').forEach(el => el.classList.remove('pick-row-match'));
        const skuNode = [...panel.querySelectorAll('[data-pick-sku]')].find(el => el.dataset.pickSku.toUpperCase() === sku.toUpperCase());
        if (!skuNode) {
          status.textContent = tr('scan.pick_no_match', 'El producto escaneado no pertenece a este pedido.');
          return;
        }
        const row = skuNode.closest('tr');
        row?.classList.add('pick-row-match');
        const pickedInput = row?.querySelector('input[name="picked"]');
        const lotSelect = row?.querySelector('select[name="lot_id"]');
        if (parsed.lotCode && lotSelect) {
          const opt = [...lotSelect.options].find(o => o.textContent.toUpperCase().includes(parsed.lotCode.toUpperCase()));
          if (opt) lotSelect.value = opt.value;
        }
        if (parsed.quantity && pickedInput) pickedInput.value = String(parsed.quantity);
        pickedInput?.focus();
        status.textContent = `${sku}${gs1Tags ? ' · ' + gs1Tags : ''}`;
        return;
      }

      // Auto-populate GS1-128 / SSCC-18 extracted fields on movement or receipt forms
      if (form) {
        if (parsed.lotCode && form.elements.lot_code) form.elements.lot_code.value = parsed.lotCode;
        if (parsed.mfgDate && form.elements.mfg_date) form.elements.mfg_date.value = parsed.mfgDate;
        if (parsed.expiryDate && form.elements.expiry_date) form.elements.expiry_date.value = parsed.expiryDate;
        if (parsed.serialCode && form.elements.serial_codes) form.elements.serial_codes.value = parsed.serialCode;
        if (parsed.quantity && form.elements.quantity && !form.elements.quantity.value) form.elements.quantity.value = String(parsed.quantity);
        if (parsed.sscc && form.elements.note && !form.elements.note.value.includes(parsed.sscc)) {
          form.elements.note.value = form.elements.note.value
            ? `${form.elements.note.value} · SSCC:${parsed.sscc}`
            : `SSCC:${parsed.sscc}`;
        }
      }

      // Mode 2: PO Receipt scan (/compras)
      if (mode === 'receive' && lineSelect) {
        if (!first && parsed.sscc) {
          status.textContent = gs1Tags || `SSCC ${parsed.sscc}`;
          form?.elements?.note?.focus();
          return;
        }
        const sku = first?.sku || q.toUpperCase();
        const opt = [...lineSelect.options].find(o => o.textContent.toUpperCase().startsWith(sku.toUpperCase() + ' '));
        if (!opt) {
          status.textContent = tr('scan.receive_no_match', 'El producto no coincide con un renglón pendiente de esta orden.');
          return;
        }
        lineSelect.value = opt.value;
        status.textContent = `${first ? first.sku + ' · ' + first.name : sku}${gs1Tags ? ' · ' + gs1Tags : ''}`;
        form?.elements?.quantity?.focus();
        return;
      }

      // Mode 3: Movements / Counts scan
      if (!first) {
        status.textContent = gs1Tags ? `${tr('scan.no_match', 'Sin coincidencias.')} (${gs1Tags})` : tr('scan.no_match', 'Sin coincidencias.');
        return;
      }
      productSelect.value = String(first.id);
      const qty = first.balance / (payload.quantityScale || 1000);
      const extra = payload.data.length > 1 && !payload.exact ? ` (+${payload.data.length - 1})` : '';
      status.textContent = `${first.sku} · ${first.name} · ${tr('scan.balance', 'Saldo:')} ${qty} ${first.unit}${extra}${gs1Tags ? ' · ' + gs1Tags : ''}`;
      if (form?.elements?.quantity) {
        form.elements.quantity.focus();
      } else {
        productSelect.focus();
      }
    } catch {
      status.textContent = tr('scan.error', 'No se pudo consultar el catálogo.');
    }
  };
  btn?.addEventListener('click', lookup);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      lookup();
    }
  });

  // Progressive-enhancement camera barcode capture via native BarcodeDetector API (when allowed & supported).
  if (camBtn && typeof window.BarcodeDetector === 'function' && navigator.mediaDevices?.getUserMedia) {
    camBtn.hidden = false;
    camBtn.addEventListener('click', async () => {
      let stream = null;
      const dialog = document.createElement('dialog');
      dialog.className = 'camera-dialog';
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'secondary';
      closeBtn.textContent = tr('camera.close', 'Cerrar cámara');
      const hint = document.createElement('p');
      hint.className = 'muted note';
      hint.textContent = tr('camera.hint', 'Apunta al código de barras GTIN o GS1-128…');
      dialog.append(hint, video, closeBtn);
      document.body.append(dialog);
      const stop = () => {
        if (stream) stream.getTracks().forEach(t => t.stop());
        dialog.close();
        dialog.remove();
      };
      closeBtn.addEventListener('click', stop);
      dialog.addEventListener('cancel', stop);
      dialog.showModal();
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = stream;
        await video.play();
        const detector = new window.BarcodeDetector({ formats: ['code_128', 'ean_13', 'ean_8', 'upc_a', 'qr_code', 'data_matrix'] });
        const scanFrame = async () => {
          if (!dialog.open) return;
          try {
            const codes = await detector.detect(video);
            if (codes.length && codes[0].rawValue) {
              input.value = codes[0].rawValue;
              stop();
              lookup();
              return;
            }
          } catch {}
          requestAnimationFrame(scanFrame);
        };
        requestAnimationFrame(scanFrame);
      } catch {
        stop();
        status.textContent = tr('camera.blocked', 'Cámara no disponible o bloqueada por política. Usa un lector HID de teclado.');
      }
    });
  }
}

// Sync aria-invalid with native :user-invalid for screen reader accessibility (Modern Web Guidance).
(() => {
  const syncAria = el => {
    if (!el?.matches?.('input, select, textarea')) return;
    el.setAttribute('aria-invalid', el.matches(':user-invalid') ? 'true' : 'false');
  };
  document.querySelectorAll('input, select, textarea').forEach(el => {
    if (!el.hasAttribute('aria-invalid')) el.setAttribute('aria-invalid', 'false');
  });
  document.addEventListener('blur', ev => syncAria(ev.target), true);
  document.addEventListener('change', ev => syncAria(ev.target), true);
  document.addEventListener('invalid', ev => syncAria(ev.target), true);
})();

document.querySelector('[role="alert"][tabindex="-1"]')?.focus();

document.addEventListener('submit', event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== 'post') return;
  const submitBtn = form.querySelector('button[type="submit"], button:not([type])');
  if (submitBtn && !submitBtn.disabled) {
    submitBtn.setAttribute('aria-busy', 'true');
    submitBtn.classList.add('is-loading');
  }
});

// Interactive per-SKU demand chart switching via /api/v1/sku-series.
for (const box of document.querySelectorAll('[data-sku-chart-box]')) {
  const picker = box.querySelector('[data-sku-chart-select]');
  const svg = box.querySelector('[data-sku-svg]');
  const caption = box.querySelector('[data-sku-caption]');
  const axis = box.querySelector('[data-sku-axis]');
  if (!picker || !svg) continue;
  picker.addEventListener('change', async () => {
    const product = picker.value;
    if (!product) return;
    svg.style.opacity = '0.45';
    try {
      const res = await fetch('/api/v1/sku-series?product=' + encodeURIComponent(product), { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = await res.json();
      const pts = Array.isArray(data.daily) ? data.daily : [];
      if (!pts.length) return;
      const max = Math.max(1, ...pts.map(p => p.quantity));
      const avg = pts.reduce((s, p) => s + p.quantity, 0) / pts.length;
      const width = 560, height = 160, padTop = 14, padBottom = 10, usableH = height - padTop - padBottom;
      const barW = Math.max(6, (width / pts.length) - 4);
      const avgY = (height - padBottom - (avg / max) * usableH).toFixed(1);
      const fmt = v => (v / (data.quantityScale || 1000)).toFixed(3).replace(/\.?0+$/, '') || '0';
      const ns = 'http://www.w3.org/2000/svg';
      svg.textContent = '';
      const avgLine = document.createElementNS(ns, 'line');
      avgLine.setAttribute('class', 'chart-avg-line');
      avgLine.setAttribute('x1', '0');
      avgLine.setAttribute('y1', avgY);
      avgLine.setAttribute('x2', String(width));
      avgLine.setAttribute('y2', avgY);
      avgLine.setAttribute('stroke-dasharray', '4 4');
      svg.appendChild(avgLine);
      pts.forEach((p, idx) => {
        const h = Math.max(2, (p.quantity / max) * usableH);
        const rect = document.createElementNS(ns, 'rect');
        rect.setAttribute('class', 'chart-bar');
        rect.setAttribute('x', (idx * (width / pts.length) + 2).toFixed(1));
        rect.setAttribute('y', (height - padBottom - h).toFixed(1));
        rect.setAttribute('width', barW.toFixed(1));
        rect.setAttribute('height', h.toFixed(1));
        rect.setAttribute('rx', '3');
        const title = document.createElementNS(ns, 'title');
        title.textContent = `${p.date} — ${fmt(p.quantity)} ${data.unit}`;
        rect.appendChild(title);
        svg.appendChild(rect);
      });
      if (caption) {
        caption.textContent = '';
        const strong = document.createElement('strong');
        strong.textContent = data.sku;
        const nameSpan = document.createElement('span');
        nameSpan.className = 'caption-name';
        nameSpan.textContent = data.name;
        const unitSpan = document.createElement('span');
        unitSpan.className = 'badge neutral';
        unitSpan.textContent = data.unit;
        const avgSpan = document.createElement('span');
        avgSpan.className = 'muted note';
        avgSpan.textContent = `Prom: ${fmt(Math.round(avg))}/día`;
        caption.append(strong, nameSpan, unitSpan, avgSpan);
      }
      if (axis) {
        axis.textContent = '';
        for (const text of [pts[0].date, `Máx: ${fmt(max)}`, pts.at(-1).date]) {
          const sp = document.createElement('span');
          sp.textContent = text;
          axis.appendChild(sp);
        }
      }
    } finally {
      svg.style.opacity = '1';
    }
  });
}
