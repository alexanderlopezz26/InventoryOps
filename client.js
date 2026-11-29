'use strict';

for (const form of document.querySelectorAll('[data-movement]')) {
  const destination = form.elements.destination;
  const update = () => {
    const transfer = form.elements.kind.value === 'transfer';
    destination.closest('label').hidden = !transfer;
    destination.required = transfer;
    destination.disabled = !transfer;
  };
  form.elements.kind.addEventListener('change',update);
  update();
}

const lines = document.querySelector('[data-lines]');
if (lines) {
  const template = document.querySelector('[data-line]');
  const button = document.querySelector('[data-add-line]');
  button.hidden = lines.children.length >= 100;
  button.addEventListener('click',() => {
    lines.append(template.content.cloneNode(true));
    lines.lastElementChild.querySelector('select').focus();
    if (lines.children.length >= 100) button.hidden = true;
  });
}

const file = document.querySelector('[data-csv]');
if (file) {
  const content = file.form.elements.csv;
  file.addEventListener('change',async () => {
    file.setCustomValidity('');
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > 175000) {
      file.setCustomValidity('Selecciona un CSV de hasta 175 KB.');
      file.reportValidity();
      return;
    }
    try {
      content.value = new TextDecoder('utf-8',{ fatal:true }).decode(await selected.arrayBuffer());
    } catch {
      file.setCustomValidity('Guarda el archivo en CSV UTF-8 e inténtalo de nuevo.');
      file.reportValidity();
    }
  });
}

document.querySelector('[role="alert"][tabindex="-1"]')?.focus();
