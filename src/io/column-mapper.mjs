/**
 * Header-to-field column mapper and summary-sheet detector for Santa's Helper.
 * Pure zero-dependency ESM — safe for both Node.js CLI and browser (GitHub Pages).
 */

import { HEADER_ALIASES, SUMMARY_SHEET_PREFIXES } from '../contracts.mjs';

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

/**
 * Order used during fuzzy/substring matching so more specific fields
 * (e.g. `estPrice`, `livePrice`) claim columns before broader aliases (`price`).
 */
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

/**
 * Normalize a header string for case-insensitive comparison.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeHeader(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Resolve a single override value (0-based column index or header name) against normalized headers.
 * @param {number|string} override
 * @param {string[]} normHeaders
 * @returns {number|null}
 */
function resolveOverride(override, normHeaders) {
  if (override === null || override === undefined || override === '') return null;

  if (typeof override === 'number') {
    return Number.isInteger(override) && override >= 0 ? override : null;
  }

  const normTarget = normalizeHeader(override);
  if (!normTarget) return null;

  // Prefer exact header name match first
  const exactIdx = normHeaders.findIndex(h => h === normTarget);
  if (exactIdx !== -1) return exactIdx;

  // Numeric string index (e.g. "4")
  if (/^\d+$/.test(normTarget)) {
    const idx = Number(normTarget);
    return Number.isInteger(idx) && idx >= 0 ? idx : null;
  }

  // Fallback to substring match
  const partialIdx = normHeaders.findIndex(h => h && h.includes(normTarget));
  return partialIdx !== -1 ? partialIdx : null;
}

/**
 * Detect 0-based column indices for canonical wishlist fields from a header row.
 *
 * @param {Array<string|null|undefined>} headers
 * @param {Record<string, number|string>} [overrides={}]
 * @returns {import('../contracts.mjs').ColumnMap}
 */
export function detectColumns(headers, overrides = {}) {
  const normHeaders = Array.isArray(headers) ? headers.map(normalizeHeader) : [];
  /** @type {import('../contracts.mjs').ColumnMap} */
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

  // Pass 0: explicit user overrides (0-based index or header name)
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

  // Pass 1: exact alias matches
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

  // Pass 2: substring matches (e.g. "Live Price (USD)", "Est. Max Price ($)")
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

/**
 * Determine whether a worksheet name represents a summary, budget, or generated bundle tab
 * rather than a source wishlist data tab.
 *
 * @param {string} sheetName
 * @param {string[]} [bundleNames=[]]
 * @returns {boolean}
 */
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
