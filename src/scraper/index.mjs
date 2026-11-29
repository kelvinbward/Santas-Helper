/**
 * 2-Tier Wishlist Price Scraper Orchestrator.
 *
 * Tier 1A: Dynamic Shopify JSON/JS detection (zero hardcoded domains)
 * Tier 1B: Polite HTTP + JSON-LD / OpenGraph structured data extraction
 * Tier 2:  CAPTCHA-safe Playwright headless Chrome fallback
 */

import { normalizeDomain } from '../contracts.mjs';
import { tryScrapeShopify, clearShopifyDomainCache, shopifyDomainCache } from './shopify-detector.mjs';
import { tryScrapeHttp, convertToUsd, extractJsonLd, extractOpenGraphPrice } from './http-structured.mjs';
import { scrapeWithPlaywright } from './playwright-fallback.mjs';
import { loadCache, saveCache, getCachedEntry, setCachedEntry, parseTtl } from './cache-manager.mjs';
import { loadRetailerConfig, getRetailerTrust, annotateRetailerNote } from './retailer-trust.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Creates a per-domain polite rate limiter.
 *
 * @returns {(domain: string, minMs: number) => Promise<void>}
 */
export function createPoliteDelayer() {
  const lastDomainTime = new Map();
  return async function politeDelay(domain, minMs = 500) {
    const key = String(domain || 'default').toLowerCase();
    const prev = lastDomainTime.get(key) || 0;
    const wait = minMs - (Date.now() - prev);
    if (wait > 0) await sleep(wait);
    lastDomainTime.set(key, Date.now());
  };
}

function finalizeResult(domain, rawResult, retailerConfig) {
  const note = annotateRetailerNote(domain, rawResult.note || '', retailerConfig);
  return {
    status: rawResult.status || 'error',
    price: rawResult.price !== undefined ? rawResult.price : null,
    compareAt: rawResult.compareAt ?? null,
    shipping: Number.isFinite(Number(rawResult.shipping)) ? Number(rawResult.shipping) : 0,
    currency: rawResult.currency || 'USD',
    note,
  };
}

function tallyResult(stats, result) {
  if (result.price !== null && result.price !== undefined && Number.isFinite(Number(result.price))) {
    stats.updated++;
  } else if (result.status === 'blocked') {
    stats.blocked++;
  } else {
    stats.failed++;
  }
}

/**
 * Scrapes live prices for an array of ItemRecords.
 *
 * @param {Array<import('../contracts.mjs').ItemRecord>} items
 * @param {{
 *   force?: boolean,
 *   skipBrowser?: boolean,
 *   resume?: boolean,
 *   ttl?: string|number,
 *   cachePath?: string|null,
 *   retailerConfigPath?: string|null,
 *   dryRun?: boolean,
 *   onProgress?: (info: { phase: string, index: number, total: number, item: any, result?: any, source?: string }) => void
 * }} [opts]
 * @returns {Promise<{
 *   resultsMap: Map<string, { status: string, price: number|null, compareAt: number|null, shipping: number, currency: string, note: string }>,
 *   stats: { total: number, skipped: number, cached: number, updated: number, failed: number, blocked: number }
 * }>}
 */
export async function scrapeItems(items = [], opts = {}) {
  const {
    force = false,
    skipBrowser = false,
    resume = false,
    ttl = '12h',
    cachePath = resume ? '.santas-helper-cache.json' : null,
    retailerConfigPath = null,
    dryRun = false,
    onProgress = null,
  } = opts;

  const stats = {
    total: items.length,
    skipped: 0,
    cached: 0,
    updated: 0,
    failed: 0,
    blocked: 0,
  };

  const resultsMap = new Map();
  const retailerConfig = loadRetailerConfig(retailerConfigPath);
  const ttlMs = parseTtl(ttl);
  const cache = cachePath ? loadCache(cachePath) : { version: 1, entries: {} };
  const politeDelay = createPoliteDelayer();

  const pwQueue = [];
  let cacheDirty = false;

  const persistIfResume = () => {
    if (resume && cachePath && !dryRun) {
      saveCache(cachePath, cache);
      cacheDirty = false;
    }
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const id = item.id ?? item.key ?? `Row${i + 1}`;
    const link = item.link ? String(item.link).trim() : '';

    if (!link) {
      stats.skipped++;
      continue;
    }

    const domain = item.domain || normalizeDomain(link);

    // Skip items that already have a livePrice unless --force is set
    if (!force && item.livePrice !== null && item.livePrice !== undefined && item.livePrice !== '') {
      stats.skipped++;
      continue;
    }

    // Skip blocked retailers per retailers.json policy
    const trust = getRetailerTrust(domain, retailerConfig);
    if (trust.tier === 'blocked') {
      const blockedResult = finalizeResult(domain, {
        status: 'blocked',
        price: null,
        shipping: 0,
        currency: item.currency || 'USD',
        note: 'Skipped (blocked retailer)',
      }, retailerConfig);
      resultsMap.set(id, blockedResult);
      stats.blocked++;
      if (onProgress) {
        onProgress({ phase: 'blocked', index: i + 1, total: items.length, item, result: blockedResult, source: 'retailer-policy' });
      }
      continue;
    }

    // Check cache (used when cachePath is set and either !force or --resume is enabled)
    if (cachePath && (!force || resume)) {
      const hit = getCachedEntry(cache, link, ttlMs);
      if (hit) {
        const finalized = finalizeResult(domain, hit, retailerConfig);
        resultsMap.set(id, finalized);
        stats.cached++;
        if (onProgress) {
          onProgress({ phase: 'cache', index: i + 1, total: items.length, item, result: finalized, source: 'cache' });
        }
        continue;
      }
    }

    if (dryRun) {
      const dryResult = finalizeResult(domain, {
        status: 'dry-run',
        price: item.livePrice ?? null,
        shipping: item.shipping ?? 0,
        currency: item.currency || 'USD',
        note: item.notes || 'Dry run (not fetched)',
      }, retailerConfig);
      resultsMap.set(id, dryResult);
      if (onProgress) {
        onProgress({ phase: 'dry-run', index: i + 1, total: items.length, item, result: dryResult, source: 'dry-run' });
      }
      continue;
    }

    // Tier 1A: Dynamic Shopify JSON/JS
    let handled = false;
    try {
      const shopRes = await tryScrapeShopify(link, domain, politeDelay);
      if (shopRes.isShopify && (shopRes.status === 'ok' || shopRes.status === 'error')) {
        const finalized = finalizeResult(domain, shopRes, retailerConfig);
        resultsMap.set(id, finalized);
        tallyResult(stats, finalized);
        setCachedEntry(cache, link, finalized);
        cacheDirty = true;
        persistIfResume();
        if (onProgress) {
          onProgress({ phase: 'shopify', index: i + 1, total: items.length, item, result: finalized, source: 'shopify' });
        }
        handled = true;
      }
    } catch {
      // Fall through to Tier 1B
    }
    if (handled) continue;

    // Tier 1B: HTTP structured data (JSON-LD / OpenGraph)
    try {
      const httpRes = await tryScrapeHttp(link, domain, politeDelay);
      if (httpRes.status === 'ok' || httpRes.status === 'error') {
        const finalized = finalizeResult(domain, httpRes, retailerConfig);
        resultsMap.set(id, finalized);
        tallyResult(stats, finalized);
        setCachedEntry(cache, link, finalized);
        cacheDirty = true;
        persistIfResume();
        if (onProgress) {
          onProgress({ phase: 'http', index: i + 1, total: items.length, item, result: finalized, source: 'http' });
        }
        handled = true;
      }
    } catch {
      // Fall through to Tier 2
    }
    if (handled) continue;

    pwQueue.push({ ...item, id, link, domain });
  }

  // Tier 2: Playwright headless Chrome fallback
  if (!dryRun && pwQueue.length > 0) {
    if (skipBrowser) {
      for (let i = 0; i < pwQueue.length; i++) {
        const item = pwQueue[i];
        const finalized = finalizeResult(item.domain, {
          status: 'blocked',
          price: null,
          shipping: 0,
          currency: 'USD',
          note: 'Needs manual check - Browser fallback skipped',
        }, retailerConfig);
        resultsMap.set(item.id, finalized);
        stats.blocked++;
        if (onProgress) {
          onProgress({ phase: 'skipped-browser', index: i + 1, total: pwQueue.length, item, result: finalized, source: 'skipped-browser' });
        }
      }
    } else {
      let pwIndex = 0;
      await scrapeWithPlaywright(pwQueue, politeDelay, {
        onItemDone: (item, rawRes) => {
          pwIndex++;
          const finalized = finalizeResult(item.domain, rawRes, retailerConfig);
          resultsMap.set(item.id, finalized);
          tallyResult(stats, finalized);
          setCachedEntry(cache, item.link, finalized);
          cacheDirty = true;
          persistIfResume();
          if (onProgress) {
            onProgress({ phase: 'playwright', index: pwIndex, total: pwQueue.length, item, result: finalized, source: 'playwright' });
          }
        },
      });
    }
  }

  if (cacheDirty && cachePath && !dryRun) {
    saveCache(cachePath, cache);
  }

  return { resultsMap, stats };
}

export {
  tryScrapeShopify,
  clearShopifyDomainCache,
  shopifyDomainCache,
  tryScrapeHttp,
  convertToUsd,
  extractJsonLd,
  extractOpenGraphPrice,
  scrapeWithPlaywright,
  loadCache,
  saveCache,
  getCachedEntry,
  setCachedEntry,
  parseTtl,
  loadRetailerConfig,
  getRetailerTrust,
  annotateRetailerNote,
};
