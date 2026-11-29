import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseTtl,
  loadCache,
  saveCache,
  getCachedEntry,
  setCachedEntry,
  annotateRetailerNote,
  convertToUsd,
  extractOpenGraphPrice,
  scrapeItems,
} from '../src/scraper/index.mjs';
import { parseJsonLdProduct } from '../src/scraper/http-structured.mjs';

describe('scraper: parseTtl & cache manager', () => {
  it('parses human-readable TTL strings and edge cases', () => {
    assert.equal(parseTtl('30s'), 30 * 1000);
    assert.equal(parseTtl('15m'), 15 * 60 * 1000);
    assert.equal(parseTtl('12h'), 12 * 60 * 60 * 1000);
    assert.equal(parseTtl('2d'), 2 * 24 * 60 * 60 * 1000);
    assert.equal(parseTtl('0'), 0);
    assert.equal(parseTtl('off'), 0);
    assert.equal(parseTtl(5000), 5000);
    assert.equal(parseTtl('invalid', 1234), 1234);
  });

  it('saves, loads, and validates fresh vs expired cache entries', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'santas-helper-cache-'));
    const cachePath = path.join(tmpDir, 'cache.json');

    try {
      const cache = loadCache(cachePath);
      assert.deepEqual(cache.entries, {});

      const freshUrl = 'https://example.com/fresh';
      const staleUrl = 'https://example.com/stale';

      setCachedEntry(cache, freshUrl, { status: 'ok', price: 19.99, note: 'In Stock' });
      cache.entries[staleUrl] = {
        status: 'ok',
        price: 49.99,
        note: 'In Stock',
        scrapedAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
      };

      saveCache(cachePath, cache);
      const reloaded = loadCache(cachePath);

      const ttl12h = parseTtl('12h');
      const freshHit = getCachedEntry(reloaded, freshUrl, ttl12h);
      assert.ok(freshHit);
      assert.equal(freshHit.price, 19.99);

      const staleHit = getCachedEntry(reloaded, staleUrl, ttl12h);
      assert.equal(staleHit, null);

      // TTL of 0 disables cache hits
      assert.equal(getCachedEntry(reloaded, freshUrl, 0), null);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('scraper: annotateRetailerNote', () => {
  const retailerConfig = {
    trusted: ['example.com'],
    caution: { 'sketchy-shop.com': 'Long shipping times' },
    blocked: { 'scam-store.net': 'Known counterfeit seller' },
  };

  it('leaves trusted domains clean', () => {
    assert.equal(annotateRetailerNote('www.example.com', 'In Stock', retailerConfig), 'In Stock');
  });

  it('annotates caution and blocked domains and deduplicates tags', () => {
    const cautionOnce = annotateRetailerNote('sketchy-shop.com', 'In Stock', retailerConfig);
    assert.equal(cautionOnce, 'In Stock [Caution: Long shipping times]');
    // Calling again should not duplicate the tag
    const cautionTwice = annotateRetailerNote('sketchy-shop.com', cautionOnce, retailerConfig);
    assert.equal(cautionTwice, cautionOnce);

    const blockedOnce = annotateRetailerNote('sub.scam-store.net', 'In Stock', retailerConfig);
    assert.equal(blockedOnce, 'In Stock [WARNING: Known counterfeit seller]');
    const blockedTwice = annotateRetailerNote('sub.scam-store.net', blockedOnce, retailerConfig);
    assert.equal(blockedTwice, blockedOnce);
  });
});

describe('scraper: convertToUsd, parseJsonLdProduct, extractOpenGraphPrice', () => {
  it('converts USD and foreign currencies accurately', () => {
    assert.deepEqual(convertToUsd(29.99, 'USD'), {
      priceUsd: 29.99,
      currency: 'USD',
      fxNote: null,
    });

    const cad = convertToUsd(100, 'CAD', { CAD: 0.72 });
    assert.equal(cad.priceUsd, 72);
    assert.equal(cad.currency, 'CAD');
    assert.match(cad.fxNote, /Converted from CAD 100\.00/);

    const unknown = convertToUsd(50, 'XYZ', { USD: 1 });
    assert.equal(unknown.priceUsd, 50);
    assert.equal(unknown.currency, 'XYZ');
    assert.match(unknown.fxNote, /no FX rate/i);
  });

  it('parses JSON-LD Product and AggregateOffer blocks', () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Sample Hoodie",
            "offers": {
              "@type": "Offer",
              "price": "34.95",
              "priceCurrency": "USD",
              "availability": "https://schema.org/InStock",
              "shippingDetails": {
                "shippingRate": { "value": "4.99" }
              }
            }
          }
        </script>
      </head></html>
    `;
    const parsed = parseJsonLdProduct(html);
    assert.ok(parsed);
    assert.equal(parsed.price, 34.95);
    assert.equal(parsed.currency, 'USD');
    assert.match(parsed.availability, /InStock/);
    assert.equal(parsed.shipping, 4.99);
  });

  it('extracts OpenGraph / meta product pricing', () => {
    const html = `
      <html><head>
        <meta property="product:price:amount" content="42.50" />
        <meta property="product:price:currency" content="EUR" />
        <meta property="product:availability" content="in stock" />
      </head></html>
    `;
    const og = extractOpenGraphPrice(html);
    assert.ok(og);
    assert.equal(og.price, 42.5);
    assert.equal(og.currency, 'EUR');
    assert.equal(og.availability, 'in stock');
    assert.equal(og.shipping, 0);
  });
});

describe('scraper: scrapeItems (dryRun & cache hits)', () => {
  it('supports dryRun without network calls and skips already-priced items unless force=true', async () => {
    const items = [
      { id: 'Sheet!R2', item: 'Already Priced', livePrice: 25, link: 'https://example.com/a', notes: 'In Stock' },
      { id: 'Sheet!R3', item: 'Needs Price', livePrice: null, link: 'https://example.com/b', notes: '' },
      { id: 'Sheet!R4', item: 'No Link', livePrice: null, link: '', notes: '' },
    ];

    const res = await scrapeItems(items, { dryRun: true });
    assert.equal(res.stats.total, 3);
    assert.equal(res.stats.skipped, 2); // Already Priced + No Link
    assert.equal(res.resultsMap.size, 1);
    assert.equal(res.resultsMap.get('Sheet!R3').status, 'dry-run');
  });

  it('serves fresh cache hits and increments stats.cached without hitting the network', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'santas-helper-scrape-'));
    const cachePath = path.join(tmpDir, 'cache.json');

    try {
      const cache = { version: 1, entries: {} };
      setCachedEntry(cache, 'https://example.com/cached-item', {
        status: 'ok',
        price: 39.99,
        compareAt: 49.99,
        shipping: 0,
        currency: 'USD',
        note: 'In Stock; Sale',
      });
      saveCache(cachePath, cache);

      const items = [
        {
          id: 'Sheet!R2',
          item: 'Cached Item',
          livePrice: null,
          link: 'https://example.com/cached-item',
          notes: '',
        },
      ];

      const res = await scrapeItems(items, {
        cachePath,
        ttl: '12h',
        skipBrowser: true,
      });

      assert.equal(res.stats.cached, 1);
      assert.equal(res.stats.updated, 0);
      assert.equal(res.stats.failed, 0);
      assert.equal(res.resultsMap.get('Sheet!R2').price, 39.99);
      assert.equal(res.resultsMap.get('Sheet!R2').note, 'In Stock; Sale');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('skips blocked retailers without network calls and annotates with WARNING', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'santas-helper-blocked-'));
    const retailersPath = path.join(tmpDir, 'retailers.json');

    try {
      await fs.writeFile(
        retailersPath,
        JSON.stringify({
          trusted: [],
          caution: {},
          blocked: { 'scam-store.example': 'Known dropshipper with high chargeback risk' },
        }),
        'utf8'
      );

      const items = [
        {
          id: 'Sheet!R2',
          item: 'Risky Listing',
          livePrice: null,
          link: 'https://www.scam-store.example/item/123',
          notes: '',
        },
      ];

      const res = await scrapeItems(items, {
        retailerConfigPath: retailersPath,
        skipBrowser: true,
      });

      assert.equal(res.stats.blocked, 1);
      assert.equal(res.stats.updated, 0);
      assert.equal(res.stats.failed, 0);
      const entry = res.resultsMap.get('Sheet!R2');
      assert.equal(entry.status, 'blocked');
      assert.equal(entry.price, null);
      assert.match(entry.note, /\[WARNING: Known dropshipper with high chargeback risk\]/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
