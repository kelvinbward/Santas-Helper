/**
 * Backward-compatible thin wrapper for `npm run scrape` and `npm run scrape:force`.
 * Delegates to `src/io` + `src/scraper` (+ optional `src/reporting` price history).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isItemInStock, parseShippingFromNote } from '../src/contracts.mjs';
import { loadSpreadsheet, saveSpreadsheet } from '../src/io/index.mjs';
import { scrapeItems } from '../src/scraper/index.mjs';
import {
  loadPriceHistory,
  savePriceHistory,
  recordSnapshot,
  computePriceDiffs,
} from '../src/reporting/index.mjs';

const DEFAULT_INPUT = 'wishlist.csv';
const DEFAULT_OUTPUT = 'wishlist.csv';

function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    input: DEFAULT_INPUT,
    output: DEFAULT_OUTPUT,
    force: false,
    skipBrowser: false,
    resume: false,
    ttl: '12h',
    cache: null,
    retailers: fs.existsSync(path.resolve('retailers.json')) ? 'retailers.json' : null,
    history: 'price-history.json',
    noHistory: false,
    dryRun: false,
    sheets: undefined,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = argv[++i];
    else if (a === '--output' && argv[i + 1]) opts.output = argv[++i];
    else if (a === '--force') opts.force = true;
    else if (a === '--skip-browser') opts.skipBrowser = true;
    else if (a === '--resume') opts.resume = true;
    else if (a === '--ttl' && argv[i + 1]) opts.ttl = argv[++i];
    else if (a === '--cache' && argv[i + 1]) opts.cache = argv[++i];
    else if (a === '--retailers' && argv[i + 1]) opts.retailers = argv[++i];
    else if (a === '--history' && argv[i + 1]) opts.history = argv[++i];
    else if (a === '--no-history') opts.noHistory = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--sheets' && argv[i + 1]) {
      opts.sheets = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    }
  }
  return opts;
}

export async function scrapePrices(opts = parseArgs()) {
  const inPath = path.resolve(opts.input || DEFAULT_INPUT);
  const outPath = path.resolve(opts.output || DEFAULT_OUTPUT);

  const loaded = await loadSpreadsheet(inPath, { sheets: opts.sheets });
  console.log(`Loaded ${loaded.items.length} rows from ${inPath} (force=${Boolean(opts.force)}).`);

  const { resultsMap, stats } = await scrapeItems(loaded.items, {
    force: Boolean(opts.force),
    skipBrowser: Boolean(opts.skipBrowser),
    resume: Boolean(opts.resume),
    ttl: opts.ttl || '12h',
    cachePath: opts.cache ? path.resolve(opts.cache) : opts.resume ? path.resolve('.santas-helper-cache.json') : null,
    retailerConfigPath: opts.retailers ? path.resolve(opts.retailers) : null,
    dryRun: Boolean(opts.dryRun),
    onProgress: ({ phase, index, total, item, result }) => {
      const priceStr = result?.price !== null && result?.price !== undefined
        ? `$${Number(result.price).toFixed(2)}`
        : 'N/A';
      console.log(`[${index}/${total}] ${phase.toUpperCase().padEnd(10)} ${item.id} ${priceStr} [${result?.note || ''}] - ${item.item}`);
    },
  });

  if (!opts.noHistory && opts.history) {
    const historyPath = path.resolve(opts.history);
    const prevHistory = loadPriceHistory(historyPath);
    const mergedItems = loaded.items.map(item => {
      const res = resultsMap.get(item.id);
      if (!res) return item;
      const notes = res.note || item.notes;
      return {
        ...item,
        livePrice: res.price !== null && res.price !== undefined ? Number(res.price) : item.livePrice,
        notes,
        shipping: res.shipping ? Number(res.shipping) : parseShippingFromNote(notes),
        inStock: isItemInStock(notes),
      };
    });
    const diffs = computePriceDiffs(prevHistory, mergedItems);
    if (diffs.drops.length || diffs.restocks.length || diffs.newlySoldOut.length) {
      console.log(
        `Price history diffs: ${diffs.drops.length} drop(s), ${diffs.restocks.length} restock(s), ${diffs.newlySoldOut.length} newly sold out`
      );
    }
    if (!opts.dryRun) {
      savePriceHistory(historyPath, recordSnapshot(prevHistory, mergedItems));
    }
  }

  if (opts.dryRun) {
    console.log(`\nDry run complete | Total: ${stats.total} | Skipped: ${stats.skipped} | Cached: ${stats.cached}`);
    return { resultsMap, stats };
  }

  const saved = await saveSpreadsheet(loaded, outPath, resultsMap);
  console.log(
    `\nSaved ${saved.outputPath} | Updated: ${stats.updated} | Cached: ${stats.cached} | Skipped: ${stats.skipped} | Blocked: ${stats.blocked} | Failed: ${stats.failed}`
  );
  return { resultsMap, stats, outputPath: saved.outputPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  scrapePrices().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
