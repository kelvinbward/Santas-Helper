/**
 * Canonical data contracts, header aliases, and defaults for Santa's Helper (`santas-helper`).
 * Pure zero-dependency ESM — self-contained browser mirror of `src/contracts.mjs`.
 */

/**
 * @typedef {Object} ItemRecord
 * @property {string} id            Unique key (e.g. "Clothes!R11" or "CSV!R2")
 * @property {string} sheet         Source tab/sheet name
 * @property {number} row           1-based row number in source sheet
 * @property {string} category      Category / section / store label
 * @property {string} item          Item display name
 * @property {number|string} priority 1, 2, 3, or "Unranked"
 * @property {number|null} estPrice Estimated max price (USD)
 * @property {number|null} livePrice Current live price (USD)
 * @property {number} shipping      Parsed shipping cost (USD, default 0)
 * @property {string} currency      ISO currency code (default "USD")
 * @property {boolean} inStock      True unless marked Sold Out / Ended
 * @property {string} link          Product URL
 * @property {string} domain        Normalized hostname without www.
 * @property {string} notes         Stock, sale, promo, or error notes
 * @property {string} groupRule     Optional Set:/Requires:/Pick 1: rule string
 */

/**
 * @typedef {Object} ColumnMap
 * @property {number|null} category
 * @property {number|null} item
 * @property {number|null} priority
 * @property {number|null} estPrice
 * @property {number|null} livePrice
 * @property {number|null} link
 * @property {number|null} notes
 * @property {number|null} groupRule
 */

export const HEADER_ALIASES = {
  category: ['category', 'group', 'section', 'store', 'brand', 'dept', 'department'],
  item: ['item', 'name', 'product', 'title', 'description', 'item name', 'product name'],
  priority: ['priority', 'prio', 'rank', 'importance'],
  estPrice: ['est. max price', 'est max price', 'est price', 'est. price', 'budget', 'msrp', 'target price', 'max price'],
  livePrice: ['live price', 'price', 'current price', 'usd', 'cost', 'sale price'],
  link: ['link', 'url', 'product url', 'product link', 'href', 'website', 'web link'],
  notes: ['notes', 'status', 'stock', 'availability', 'comments', 'note'],
  groupRule: ['rule', 'group / rule', 'group/rule', 'bundle rule', 'set', 'combo'],
};

export const OOS_REGEX = /sold out|listing ended|\bsold\b|out of stock|discontinued|unavailable/i;

export const SUMMARY_SHEET_PREFIXES = [
  'overview',
  'summary',
  'budget -',
  'wishlist cost analysis',
  'price history',
];

export const DEFAULT_TIERS = [500, 750, 1000];

export const DEFAULT_PRIORITY_WEIGHTS = {
  1: 3.0,
  2: 2.0,
  3: 1.0,
  Unranked: 0.5,
};

/** Approximate static fallback FX rates to USD (overridable via config). */
export const DEFAULT_FX_TO_USD = {
  USD: 1.0,
  CAD: 0.72,
  EUR: 1.08,
  GBP: 1.27,
  AUD: 0.65,
  JPY: 0.0066,
};

export function normalizeDomain(url) {
  if (!url) return '';
  try {
    return new URL(String(url).trim()).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function normalizePriority(val) {
  if (val === 1 || val === '1' || val === '1.0') return 1;
  if (val === 2 || val === '2' || val === '2.0') return 2;
  if (val === 3 || val === '3' || val === '3.0') return 3;
  return 'Unranked';
}

export function parseShippingFromNote(note) {
  if (!note) return 0;
  const m = String(note).match(/\+\s*\$([0-9,]+(?:\.\d{2})?)\s*ship/i);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

export function isItemInStock(note) {
  return !OOS_REGEX.test(String(note || ''));
}

export function effectivePrice(item, includeShipping = false) {
  if (item.livePrice === null || item.livePrice === undefined || Number.isNaN(Number(item.livePrice))) {
    return null;
  }
  const base = Number(item.livePrice);
  const ship = includeShipping ? Number(item.shipping || 0) : 0;
  return Number((base + ship).toFixed(2));
}
