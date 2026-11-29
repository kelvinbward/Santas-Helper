import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSpreadsheet } from '../src/io/index.mjs';
import {
  recordSnapshot,
  computePriceDiffs,
  generateMarkdownReport,
  buildGSheetsBatchOps,
} from '../src/reporting/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_XLSX = path.join(__dirname, 'fixtures', 'sample.xlsx');

describe('reporting: recordSnapshot & computePriceDiffs', () => {
  it('detects price drops, increases, restocks, newly sold out, and all-time lows', () => {
    const day1Items = [
      {
        id: 'Wishlist!R2',
        sheet: 'Wishlist',
        category: 'Clothes',
        item: 'Sample Hoodie',
        livePrice: 40.0,
        inStock: true,
        link: 'https://example.com/hoodie',
        domain: 'example.com',
        notes: 'In Stock',
      },
      {
        id: 'Wishlist!R3',
        sheet: 'Wishlist',
        category: 'Clothes',
        item: 'Sample Sweatpants',
        livePrice: 25.0,
        inStock: true,
        link: 'https://example.com/sweats',
        domain: 'example.com',
        notes: 'In Stock',
      },
      {
        id: 'Wishlist!R4',
        sheet: 'Wishlist',
        category: 'Clothes',
        item: 'Sold Out Jacket',
        livePrice: 80.0,
        inStock: false,
        link: 'https://example.com/jacket',
        domain: 'example.com',
        notes: 'Sold Out',
      },
      {
        id: 'Wishlist!R5',
        sheet: 'Wishlist',
        category: 'Toys',
        item: 'Sample Blaster',
        livePrice: 44.97,
        inStock: true,
        link: 'https://example.com/blaster',
        domain: 'example.com',
        notes: 'In Stock',
      },
    ];

    const hist1 = recordSnapshot(null, day1Items, '2026-11-01T00:00:00.000Z');
    assert.equal(Object.keys(hist1.entries).length, 4);
    assert.equal(hist1.entries['https://example.com/hoodie'].minPrice, 40.0);

    // Day 2:
    // - Hoodie drops from $40 -> $30 (drop + all-time low)
    // - Sweatpants increases from $25 -> $32 (increase)
    // - Jacket restocks (inStock false -> true)
    // - Blaster sells out (inStock true -> false)
    const day2Items = [
      { ...day1Items[0], livePrice: 30.0 },
      { ...day1Items[1], livePrice: 32.0 },
      { ...day1Items[2], inStock: true, notes: 'In Stock' },
      { ...day1Items[3], inStock: false, notes: 'Sold Out' },
    ];

    const diffs = computePriceDiffs(hist1, day2Items);

    assert.equal(diffs.drops.length, 1);
    assert.equal(diffs.drops[0].item, 'Sample Hoodie');
    assert.equal(diffs.drops[0].delta, -10);

    assert.equal(diffs.allTimeLows.length, 1);
    assert.equal(diffs.allTimeLows[0].item, 'Sample Hoodie');
    assert.equal(diffs.allTimeLows[0].previousMinPrice, 40);

    assert.equal(diffs.increases.length, 1);
    assert.equal(diffs.increases[0].item, 'Sample Sweatpants');
    assert.equal(diffs.increases[0].delta, 7);

    assert.equal(diffs.restocks.length, 1);
    assert.equal(diffs.restocks[0].item, 'Sold Out Jacket');

    assert.equal(diffs.newlySoldOut.length, 1);
    assert.equal(diffs.newlySoldOut[0].item, 'Sample Blaster');

    // Recording day 2 updates minPrice/maxPrice and appends snapshots only on change
    const hist2 = recordSnapshot(hist1, day2Items, '2026-11-02T00:00:00.000Z');
    assert.equal(hist2.entries['https://example.com/hoodie'].minPrice, 30);
    assert.equal(hist2.entries['https://example.com/hoodie'].snapshots.length, 2);
    assert.equal(hist2.entries['https://example.com/sweats'].maxPrice, 32);
  });
});

describe('reporting: generateMarkdownReport', () => {
  it('renders all major report sections when items, diffs, bundles, and caution items are provided', () => {
    const items = [
      {
        id: 'Wishlist!R2',
        sheet: 'Wishlist',
        category: 'Clothes',
        item: 'Sample Hoodie',
        priority: 1,
        estPrice: 60,
        livePrice: 30,
        shipping: 0,
        inStock: true,
        link: 'https://example.com/hoodie',
        domain: 'example.com',
        notes: 'In Stock',
      },
      {
        id: 'Wishlist!R3',
        sheet: 'Wishlist',
        category: 'Toys',
        item: 'Blocked Toy',
        priority: 2,
        estPrice: 50,
        livePrice: null,
        shipping: 0,
        inStock: true,
        link: 'https://example.com/toy',
        domain: 'example.com',
        notes: 'Needs manual check - blocked',
      },
    ];

    const diffs = {
      drops: [
        {
          key: 'https://example.com/hoodie',
          item: 'Sample Hoodie',
          domain: 'example.com',
          link: 'https://example.com/hoodie',
          previousPrice: 40,
          currentPrice: 30,
          delta: -10,
          deltaPct: -25,
        },
      ],
      allTimeLows: [
        {
          key: 'https://example.com/hoodie',
          item: 'Sample Hoodie',
          domain: 'example.com',
          previousMinPrice: 40,
          currentPrice: 30,
          delta: -10,
          deltaPct: -25,
        },
      ],
      restocks: [],
      newlySoldOut: [],
      increases: [],
    };

    const solvedBundles = [
      {
        name: 'Best Value Mix',
        tiers: [
          { budget: 500, spent: 30, remaining: 470, itemCount: 1, p1Count: 1 },
        ],
      },
    ];

    const md = generateMarkdownReport({
      items,
      solvedBundles,
      diffs,
      stats: { scraped: 1, cached: 0, failed: 1, generatedAt: '2026-11-28T00:00:00.000Z' },
      includeShipping: false,
    });

    assert.match(md, /# Santa's Helper/);
    assert.match(md, /## Summary & Coverage/);
    assert.match(md, /## Category Breakdown/);
    assert.match(md, /## Price Drops & Restock Alerts/);
    assert.match(md, /### Price Drops/);
    assert.match(md, /\*\(All-Time Low\)\*/);
    assert.match(md, /## Tiered Bundle Comparison/);
    assert.match(md, /Best Value Mix/);
    assert.match(md, /## Manual Check \/ Caution Retailers/);
    assert.match(md, /Blocked Toy/);
  });
});

describe('reporting: buildGSheetsBatchOps', () => {
  it('generates narrow column write ops for Wishlist tab on sample.xlsx', async () => {
    const { workbook } = await loadSpreadsheet(SAMPLE_XLSX);
    const ops = buildGSheetsBatchOps(workbook);

    // sample.xlsx has 1 category sheet ("Wishlist") and no Overview/bundle tabs -> 5 narrow column ops (A, B, E, F, G)
    assert.equal(ops.length, 5);
    const ranges = ops.map(o => o.range);
    assert.ok(ranges.includes('Wishlist!A2:A10') || ranges.includes('Wishlist!A2:A9'));
    assert.ok(ops.every(o => o.op === 'write' && Array.isArray(o.data)));

    // Column B should serialize hyperlinks as =HYPERLINK(...)
    const colBOp = ops.find(o => o.range.startsWith('Wishlist!B2:B'));
    assert.ok(colBOp);
    assert.equal(colBOp.data[0][0], '=HYPERLINK("https://example.com/hoodie","Sample Hoodie")');

    // Column E should contain numeric live prices
    const colEOp = ops.find(o => o.range.startsWith('Wishlist!E2:E'));
    assert.ok(colEOp);
    assert.equal(colEOp.data[0][0], 30);
  });
});
