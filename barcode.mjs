// Basic GTIN (8/12/13/14), SSCC-18 (AI 00), and GS1-128 Application Identifier parser for HID keyboard-wedge scanners.
// NOTE: This is a lightweight local parser for operational convenience; it does NOT claim GS1 certification.

export const BARCODE_DISCLAIMER =
  'Soporte básico local para lectura GTIN / GS1-128 / SSCC-18 vía lector HID de teclado (sin certificación oficial GS1).';

export function computeMod10CheckDigit(bodyDigits) {
  const digits = String(bodyDigits ?? '');
  if (!/^[0-9]+$/.test(digits)) return null;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export const computeGtinCheckDigit = computeMod10CheckDigit;

export function validateGtin(code) {
  const clean = String(code ?? '').trim();
  if (!/^(?:[0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})$/.test(clean)) return false;
  return computeMod10CheckDigit(clean.slice(0, -1)) === Number(clean.at(-1));
}

export function validateSscc(code) {
  const clean = String(code ?? '').trim();
  if (!/^[0-9]{18}$/.test(clean)) return false;
  return computeMod10CheckDigit(clean.slice(0, -1)) === Number(clean.at(-1));
}

export function gtinLookupCandidates(gtin) {
  const clean = String(gtin ?? '').trim();
  if (!/^[0-9]{8,14}$/.test(clean)) return [];
  const candidates = new Set([clean]);
  if (clean.length === 14 && clean.startsWith('0')) {
    candidates.add(clean.slice(1)); // GTIN-13 / EAN-13
    if (clean.startsWith('00')) candidates.add(clean.slice(2)); // GTIN-12 / UPC-A
  } else if (clean.length === 13) {
    candidates.add('0' + clean);
  } else if (clean.length === 12) {
    candidates.add('00' + clean);
    candidates.add('0' + clean);
  }
  return [...candidates];
}

export function parseGs1Date(yymmdd) {
  const s = String(yymmdd ?? '');
  if (!/^[0-9]{6}$/.test(s)) return null;
  const yy = Number(s.slice(0, 2));
  const mm = Number(s.slice(2, 4));
  let dd = Number(s.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  const maxDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  if (dd === 0) dd = maxDay; // GS1 convention: DD=00 means last day of month
  if (dd < 1 || dd > maxDay) return null;
  return `${String(year).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

const FIXED_AIS = new Map([
  ['00', 18], // SSCC-18 (Serial Shipping Container Code)
  ['01', 14], // GTIN-14
  ['02', 14], // Contained GTIN-14
  ['11', 6],  // Production date YYMMDD
  ['13', 6],  // Packaging date YYMMDD
  ['15', 6],  // Best-before date YYMMDD
  ['17', 6]   // Expiration date YYMMDD
]);

const VARIABLE_AIS = new Map([
  ['10', 20], // Batch / Lot number
  ['21', 20], // Serial number
  ['30', 8],  // Variable count
  ['37', 8]   // Count of trade items contained in a logistic unit
]);

function parseParenthesizedGs1(input) {
  const ais = {};
  const regex = /\(([0-9]{2,4})\)([^()]*)/g;
  let match;
  let consumed = 0;
  while ((match = regex.exec(input)) !== null) {
    const [, ai, rawVal] = match;
    const val = rawVal.replace(/\x1d/g, '').trim();
    if (!val) continue;
    ais[ai] = val;
    consumed += match[0].length;
  }
  if (!Object.keys(ais).length || consumed < input.length - 4) return null;
  return ais;
}

function parseRawGs1(input) {
  // Strip AIM symbology prefix (]C1 for GS1-128, ]d2 for GS1 DataMatrix, ]e0 for GS1 DataBar)
  const str = input.replace(/^(?:\]C1|\]d2|\]e0|\]Q3)/, '').replace(/<GS>/gi, '\x1d');
  if (str.length <= 14 && !str.includes('\x1d')) return null;
  if (!/^(?:00|01|02|10|11|15|17|21|30|37)/.test(str)) return null;
  const ais = {};
  let pos = 0;
  let guard = 0;
  while (pos < str.length && guard++ < 20) {
    if (str[pos] === '\x1d') { pos++; continue; }
    const ai2 = str.slice(pos, pos + 2);
    if (FIXED_AIS.has(ai2)) {
      const len = FIXED_AIS.get(ai2);
      const val = str.slice(pos + 2, pos + 2 + len);
      if (val.length !== len) return null;
      ais[ai2] = val;
      pos += 2 + len;
    } else if (VARIABLE_AIS.has(ai2)) {
      const maxLen = VARIABLE_AIS.get(ai2);
      const gsIdx = str.indexOf('\x1d', pos + 2);
      const end = gsIdx >= 0 ? Math.min(gsIdx, pos + 2 + maxLen) : Math.min(str.length, pos + 2 + maxLen);
      const val = str.slice(pos + 2, end);
      if (!val) return null;
      ais[ai2] = val;
      pos = gsIdx >= 0 ? gsIdx + 1 : end;
    } else {
      return null;
    }
  }
  return Object.keys(ais).length ? ais : null;
}

export function parseBarcode(rawInput) {
  const raw = String(rawInput ?? '').trim();
  const base = {
    raw, format: 'empty', gtin: null, gtinValid: false, sscc: null, ssccValid: false,
    lookupCandidates: [], lotCode: null, serialCode: null, mfgDate: null, expiryDate: null,
    quantity: null, ais: {}, certified: false, disclaimer: BARCODE_DISCLAIMER
  };
  if (!raw) return base;

  let ais = null;
  if (raw.includes('(') && raw.includes(')')) {
    ais = parseParenthesizedGs1(raw);
  }
  if (!ais) {
    ais = parseRawGs1(raw);
  }

  if (ais) {
    const sscc = ais['00'] ?? null;
    const gtin = ais['01'] ?? ais['02'] ?? null;
    const mfgDate = parseGs1Date(ais['11'] ?? ais['13']);
    const expiryDate = parseGs1Date(ais['17'] ?? ais['15']);
    const qtyRaw = ais['30'] ?? ais['37'] ?? null;
    const quantity = qtyRaw && /^[0-9]+$/.test(qtyRaw) ? Number(qtyRaw) : null;
    return {
      ...base,
      format: 'gs1-128',
      gtin,
      gtinValid: gtin ? validateGtin(gtin) : false,
      sscc,
      ssccValid: sscc ? validateSscc(sscc) : false,
      lookupCandidates: gtin ? gtinLookupCandidates(gtin) : (sscc ? [sscc] : [raw]),
      lotCode: ais['10'] ?? null,
      serialCode: ais['21'] ?? null,
      mfgDate,
      expiryDate,
      quantity,
      ais
    };
  }

  const stripped = raw.replace(/^(?:\]E0|\]C0)/, '');
  if (/^[0-9]{18}$/.test(stripped)) {
    return {
      ...base,
      format: 'sscc',
      sscc: stripped,
      ssccValid: validateSscc(stripped),
      lookupCandidates: [stripped]
    };
  }
  if (/^(?:[0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})$/.test(stripped)) {
    return {
      ...base,
      format: 'gtin',
      gtin: stripped,
      gtinValid: validateGtin(stripped),
      lookupCandidates: gtinLookupCandidates(stripped)
    };
  }

  return {
    ...base,
    format: 'plain',
    lookupCandidates: [raw]
  };
}
