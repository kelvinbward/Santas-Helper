import fs from 'node:fs';
import path from 'node:path';
import { isItemInStock, normalizeDomain } from '../contracts.mjs';

const PRICE_EPSILON = 0.005;

/**
 * Derive a stable tracking key for an item.
 * Prefers product URL (`item.link`), falling back to `item.id`.
 * @param {import('../contracts.mjs').ItemRecord} item
 * @returns {string}
 */
export function getHistoryKey(item) {
  if (!item) return '';
  const link = typeof item.link === 'string' ? item.link.trim() : '';
  if (link) return link;
  return typeof item.id === 'string' ? item.id.trim() : '';
}

function toFinitePrice(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

function createEmptyHistory() {
  return {
    version: 1,
    updatedAt: null,
    entries: {},
  };
}

function normalizeHistoryObject(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyHistory();
  if (raw.entries && typeof raw.entries === 'object') {
    return {
      version: raw.version || 1,
      updatedAt: raw.updatedAt || null,
      entries: { ...raw.entries },
    };
  }
  // Support legacy/raw map of { [key]: entry }
  const entries = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v && typeof v === 'object' && ('snapshots' in v || 'lastPrice' in v)) {
      entries[k] = v;
    }
  }
  return {
    version: 1,
    updatedAt: null,
    entries,
  };
}

/**
 * Load price history JSON from disk. Returns an empty history structure if missing.
 * @param {string} historyPath
 * @returns {{ version: number, updatedAt: string|null, entries: Record<string, any> }}
 */
export function loadPriceHistory(historyPath) {
  if (!historyPath) return createEmptyHistory();
  const resolved = path.resolve(historyPath);
  if (!fs.existsSync(resolved)) return createEmptyHistory();
  try {
    const text = fs.readFileSync(resolved, 'utf8').trim();
    if (!text) return createEmptyHistory();
    return normalizeHistoryObject(JSON.parse(text));
  } catch {
    return createEmptyHistory();
  }
}

/**
 * Persist price history JSON to disk.
 * @param {string} historyPath
 * @param {object} history
 * @returns {string} Resolved path written
 */
export function savePriceHistory(historyPath, history) {
  const resolved = path.resolve(historyPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const normalized = normalizeHistoryObject(history);
  fs.writeFileSync(resolved, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  return resolved;
}

/**
 * Record a snapshot of items into a history object.
 * Appends `{ ts, price, inStock }` per `item.link || item.id` when price or stock
 * changed from the previous snapshot, while always updating `minPrice`, `maxPrice`,
 * `lastPrice`, `lastInStock`, and metadata.
 *
 * @param {object|null|undefined} history
 * @param {Array<import('../contracts.mjs').ItemRecord>} items
 * @param {string} [timestamp]
 * @returns {{ version: number, updatedAt: string, entries: Record<string, any> }}
 */
export function recordSnapshot(history, items, timestamp = new Date().toISOString()) {
  const next = normalizeHistoryObject(history);
  next.updatedAt = timestamp;

  for (const item of items || []) {
    const key = getHistoryKey(item);
    if (!key) continue;

    const price = toFinitePrice(item.livePrice);
    const inStock = typeof item.inStock === 'boolean' ? item.inStock : isItemInStock(item.notes);
    const existing = next.entries[key];

    const snapshots = Array.isArray(existing?.snapshots) ? [...existing.snapshots] : [];
    const lastSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
    const unchanged = lastSnap !== null && lastSnap.price === price && lastSnap.inStock === inStock;

    if (!unchanged) {
      snapshots.push({ ts: timestamp, price, inStock });
    }

    let minPrice = toFinitePrice(existing?.minPrice);
    let maxPrice = toFinitePrice(existing?.maxPrice);
    let lastPrice = toFinitePrice(existing?.lastPrice);

    if (price !== null) {
      lastPrice = price;
      minPrice = minPrice === null ? price : Math.min(minPrice, price);
      maxPrice = maxPrice === null ? price : Math.max(maxPrice, price);
    }

    next.entries[key] = {
      key,
      id: item.id || existing?.id || '',
      item: item.item || existing?.item || '',
      sheet: item.sheet || existing?.sheet || '',
      category: item.category || existing?.category || '',
      link: item.link || existing?.link || '',
      domain: item.domain || normalizeDomain(item.link) || existing?.domain || '',
      minPrice,
      maxPrice,
      lastPrice,
      lastInStock: inStock,
      lastSeenAt: timestamp,
      snapshots,
    };
  }

  return next;
}

/**
 * Compare current items against a previous price history snapshot.
 * Returns price drops, increases, restocks, newly sold-out items, and all-time lows.
 *
 * @param {object|null|undefined} previousHistory
 * @param {Array<import('../contracts.mjs').ItemRecord>} items
 * @returns {{
 *   drops: Array<object>,
 *   increases: Array<object>,
 *   restocks: Array<object>,
 *   newlySoldOut: Array<object>,
 *   allTimeLows: Array<object>
 * }}
 */
export function computePriceDiffs(previousHistory, items) {
  const prev = normalizeHistoryObject(previousHistory);
  const drops = [];
  const increases = [];
  const restocks = [];
  const newlySoldOut = [];
  const allTimeLows = [];

  for (const item of items || []) {
    const key = getHistoryKey(item);
    if (!key) continue;

    const prevEntry = prev.entries[key];
    if (!prevEntry) continue;

    const currPrice = toFinitePrice(item.livePrice);
    const currInStock = typeof item.inStock === 'boolean' ? item.inStock : isItemInStock(item.notes);
    const prevPrice = toFinitePrice(prevEntry.lastPrice);
    const prevMin = toFinitePrice(prevEntry.minPrice);
    const prevInStock = typeof prevEntry.lastInStock === 'boolean' ? prevEntry.lastInStock : null;

    const baseInfo = {
      key,
      id: item.id || prevEntry.id || '',
      item: item.item || prevEntry.item || '',
      sheet: item.sheet || prevEntry.sheet || '',
      category: item.category || prevEntry.category || '',
      link: item.link || prevEntry.link || '',
      domain: item.domain || normalizeDomain(item.link) || prevEntry.domain || '',
      previousPrice: prevPrice,
      currentPrice: currPrice,
      inStock: currInStock,
    };

    if (prevInStock === false && currInStock === true) {
      restocks.push({
        ...baseInfo,
        notes: item.notes || '',
      });
    } else if (prevInStock === true && currInStock === false) {
      newlySoldOut.push({
        ...baseInfo,
        notes: item.notes || '',
      });
    }

    if (currPrice !== null && prevPrice !== null) {
      const delta = Number((currPrice - prevPrice).toFixed(2));
      const deltaPct = prevPrice > 0 ? Number(((delta / prevPrice) * 100).toFixed(1)) : 0;

      if (delta <= -PRICE_EPSILON) {
        drops.push({
          ...baseInfo,
          delta,
          deltaPct,
          previousMinPrice: prevMin,
        });
      } else if (delta >= PRICE_EPSILON) {
        increases.push({
          ...baseInfo,
          delta,
          deltaPct,
          previousMinPrice: prevMin,
        });
      }
    }

    if (currPrice !== null && prevMin !== null && currPrice < prevMin - PRICE_EPSILON) {
      const belowMin = Number((currPrice - prevMin).toFixed(2));
      const belowMinPct = prevMin > 0 ? Number(((belowMin / prevMin) * 100).toFixed(1)) : 0;
      allTimeLows.push({
        ...baseInfo,
        previousMinPrice: prevMin,
        delta: belowMin,
        deltaPct: belowMinPct,
      });
    }
  }

  drops.sort((a, b) => a.delta - b.delta);
  increases.sort((a, b) => b.delta - a.delta);
  allTimeLows.sort((a, b) => a.delta - b.delta);

  return {
    drops,
    increases,
    restocks,
    newlySoldOut,
    allTimeLows,
  };
}
