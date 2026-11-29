/**
 * Header-to-field column mapper and summary-sheet detector for Santa's Helper.
 * Pure zero-dependency ESM — self-contained browser mirror of `src/io/column-mapper.mjs`.
 */

import { HEADER_ALIASES, SUMMARY_SHEET_PREFIXES } from './contracts.mjs';

const CANONICAL_FIELDS = [
  'category',
  'item',
  'priority',
  'estPrice',
  'livePrice',
  'link',
  'notes',
  'groupRule',
];

const FUZZY_MATCH_ORDER = [
  'estPrice',
  'livePrice',
  'groupRule',
  'link',
  'priority',
  'category',
  'item',
  'notes',
];

export function normalizeHeader(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function resolveOverride(override, normHeaders) {
  if (override === null || override === undefined || override === '') return null;

  if (typeof override === 'number') {
    return Number.isInteger(override) && override >= 0 ? override : null;
  }

  const normTarget = normalizeHeader(override);
  if (!normTarget) return null;

  const exactIdx = normHeaders.findIndex(h => h === normTarget);
  if (exactIdx !== -1) return exactIdx;

  if (/^\d+$/.test(normTarget)) {
    const idx = Number(normTarget);
    return Number.isInteger(idx) && idx >= 0 ? idx : null;
  }

  const partialIdx = normHeaders.findIndex(h => h && h.includes(normTarget));
  return partialIdx !== -1 ? partialIdx : null;
}

export function detectColumns(headers, overrides = {}) {
  const normHeaders = Array.isArray(headers) ? headers.map(normalizeHeader) : [];
  const colMap = {
    category: null,
    item: null,
    priority: null,
    estPrice: null,
    livePrice: null,
    link: null,
    notes: null,
    groupRule: null,
  };

  const claimed = new Set();

  if (overrides && typeof overrides === 'object') {
    for (const field of CANONICAL_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(overrides, field)) {
        const idx = resolveOverride(overrides[field], normHeaders);
        if (idx !== null) {
          colMap[field] = idx;
          claimed.add(idx);
        }
      }
    }
  }

  for (const field of CANONICAL_FIELDS) {
    if (colMap[field] !== null) continue;
    const aliases = HEADER_ALIASES[field] || [];
    for (let i = 0; i < normHeaders.length; i++) {
      if (claimed.has(i) || !normHeaders[i]) continue;
      if (aliases.includes(normHeaders[i])) {
        colMap[field] = i;
        claimed.add(i);
        break;
      }
    }
  }

  for (const field of FUZZY_MATCH_ORDER) {
    if (colMap[field] !== null) continue;
    const aliases = [...(HEADER_ALIASES[field] || [])].sort((a, b) => b.length - a.length);
    for (let i = 0; i < normHeaders.length; i++) {
      if (claimed.has(i) || !normHeaders[i]) continue;
      const h = normHeaders[i];
      const matched = aliases.some(alias => alias.length >= 3 && h.includes(alias));
      if (matched) {
        colMap[field] = i;
        claimed.add(i);
        break;
      }
    }
  }

  return colMap;
}

export function isSummarySheet(sheetName, bundleNames = []) {
  const norm = normalizeHeader(sheetName);
  if (!norm) return true;

  for (const prefix of SUMMARY_SHEET_PREFIXES) {
    if (norm.startsWith(prefix.toLowerCase())) {
      return true;
    }
  }

  if (Array.isArray(bundleNames) && bundleNames.length > 0) {
    for (const name of bundleNames) {
      if (normalizeHeader(name) === norm) {
        return true;
      }
    }
  }

  return false;
}
