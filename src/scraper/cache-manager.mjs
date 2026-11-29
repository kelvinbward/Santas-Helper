/**
 * JSON file cache manager with TTL support and incremental `--resume` persistence.
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * Parses a human-readable TTL string (e.g. "12h", "30m", "1d", "45s") or number into milliseconds.
 *
 * @param {string|number|null|undefined} ttlStr
 * @param {number} [defaultMs]
 * @returns {number}
 */
export function parseTtl(ttlStr, defaultMs = DEFAULT_TTL_MS) {
  if (ttlStr === null || ttlStr === undefined || ttlStr === '') return defaultMs;
  if (typeof ttlStr === 'number') {
    return Number.isFinite(ttlStr) && ttlStr >= 0 ? ttlStr : defaultMs;
  }
  const s = String(ttlStr).trim().toLowerCase();
  if (!s) return defaultMs;
  if (s === '0' || s === 'none' || s === 'off') return 0;

  const m = s.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/);
  if (!m) return defaultMs;

  const amount = parseFloat(m[1]);
  const unit = m[2] || 'ms';
  const mult = UNIT_MS[unit] ?? 1;
  return Number.isFinite(amount) ? Math.round(amount * mult) : defaultMs;
}

/**
 * Loads a cache file from disk. Returns a normalized cache object `{ version: 1, entries: {} }`.
 *
 * @param {string|null|undefined} cachePath
 * @returns {{ version: number, updatedAt?: string, entries: Record<string, any> }}
 */
export function loadCache(cachePath) {
  const empty = { version: 1, entries: {} };
  if (!cachePath) return empty;

  try {
    if (!fs.existsSync(cachePath)) return empty;
    const raw = fs.readFileSync(cachePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    if (parsed.entries && typeof parsed.entries === 'object') {
      return {
        version: parsed.version || 1,
        updatedAt: parsed.updatedAt,
        entries: { ...parsed.entries },
      };
    }
    // Support legacy flat { [url]: entry } shape
    return { version: 1, entries: { ...parsed } };
  } catch {
    return empty;
  }
}

/**
 * Saves cache JSON to disk atomically (temp file + rename) so interrupted runs do not corrupt it.
 *
 * @param {string|null|undefined} cachePath
 * @param {{ version?: number, entries: Record<string, any> }} cache
 */
export function saveCache(cachePath, cache) {
  if (!cachePath) return;

  const resolved = path.resolve(cachePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });

  const payload = JSON.stringify(
    {
      version: cache?.version || 1,
      updatedAt: new Date().toISOString(),
      entries: cache?.entries || {},
    },
    null,
    2
  );

  const tmpPath = `${resolved}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, resolved);
  } catch {
    // Fallback on Windows if rename collides with a file lock
    try { fs.unlinkSync(tmpPath); } catch {}
    fs.writeFileSync(resolved, payload, 'utf8');
  }
}

/**
 * Retrieves a cached scrape result for `url` if it exists and is within `ttlMs`.
 *
 * @param {{ entries?: Record<string, any> } | Record<string, any>} cache
 * @param {string} url
 * @param {number} [ttlMs]
 * @returns {any|null}
 */
export function getCachedEntry(cache, url, ttlMs = DEFAULT_TTL_MS) {
  if (!cache || !url) return null;
  const entries = cache.entries && typeof cache.entries === 'object' ? cache.entries : cache;
  const entry = entries[url];
  if (!entry || typeof entry !== 'object') return null;

  if (ttlMs === 0) return null;
  if (ttlMs !== Infinity && ttlMs !== null && ttlMs !== undefined) {
    const ts = entry.scrapedAt ? Date.parse(entry.scrapedAt) : NaN;
    if (!Number.isFinite(ts)) return null;
    if (Date.now() - ts > ttlMs) return null;
  }

  return entry;
}

/**
 * Updates a cache object in-memory with a fresh scrape result for `url`.
 *
 * @param {{ version?: number, entries: Record<string, any> }} cache
 * @param {string} url
 * @param {any} result
 */
export function setCachedEntry(cache, url, result) {
  if (!cache || !url || !result) return;
  if (!cache.entries || typeof cache.entries !== 'object') {
    cache.entries = {};
  }
  cache.entries[url] = {
    ...result,
    scrapedAt: new Date().toISOString(),
  };
}
