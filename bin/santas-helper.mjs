#!/usr/bin/env node
/**
 * Santa's Helper (`santas-helper`) — Zero-dependency CLI
 *
 * Commands:
 *   santas-helper init [--dir .] [--force]
 *   santas-helper scrape <inputFile> [options]
 *   santas-helper plan <inputFile> [options]
 *   santas-helper report <inputFile> [options]
 *   santas-helper export-gsheets <inputFile> [options]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

import {
  DEFAULT_TIERS,
  isItemInStock,
  normalizePriority,
  parseShippingFromNote,
} from '../src/contracts.mjs';
import {
  loadSpreadsheet,
  saveSpreadsheet,
  readXlsxWorkbook,
} from '../src/io/index.mjs';
import { scrapeItems } from '../src/scraper/index.mjs';
import {
  solveTieredBundle,
  generateDefaultAutoBundles,
  writeTieredBundleSheet,
  writeOverviewSheet,
} from '../src/planner/index.mjs';
import {
  loadPriceHistory,
  savePriceHistory,
  recordSnapshot,
  computePriceDiffs,
  generateMarkdownReport,
  exportGSheetsBatchFile,
} from '../src/reporting/index.mjs';
import { cmdSecretSanta, printSecretSantaHelp } from '../src/secret-santa/cli.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_PATH = path.resolve(__dirname, '../package.json');

const LEGACY_BUDGET_TABS = ['Budget - $500', 'Budget - $750', 'Budget - $1000'];

function getVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
    return pkg.version || '2.0.0';
  } catch {
    return '2.0.0';
  }
}

function printMainHelp() {
  console.log(`santas-helper v${getVersion()} — Multi-format wishlist scraper, budget planner & reporter

Usage:
  santas-helper <command> [arguments] [options]
  santas-helper --help | -h
  santas-helper --version | -v

Commands:
  init            Scaffold starter wishlist.csv, bundles config, and retailers.json
  scrape          Scrape live prices & stock status into .xlsx, .csv, or .tsv
  plan            Build rule-aware tiered budget bundles + Overview dashboard (.xlsx)
  report          Generate a GitHub-flavored Markdown summary, diff & bundle report
  export-gsheets  Export Google Sheets batch update JSON from a planned .xlsx workbook
  secret-santa    Run Secret Santa draws (Blind or Trusted Admin mode), wishlists & email

Run "santas-helper <command> --help" for command-specific options.`);
}

function printCommandHelp(cmd) {
  const helps = {
    init: `Usage: santas-helper init [options]

Scaffolds starter files without overwriting existing files unless --force is set.

Options:
  --dir <path>    Target directory (default: ".")
  --force         Overwrite existing scaffolded files`,

    scrape: `Usage: santas-helper scrape <inputFile> [options]

Scrapes live prices and stock status using 2-tier Shopify/HTTP + Playwright fallback.

Options:
  --output <file>      Output path (default: <inputFile> for CSV/TSV, <stem>_updated.xlsx for XLSX)
  --sheets <list>      Comma-separated sheet names to include (XLSX only)
  --map <pairs>        Header overrides, e.g. "livePrice=Cost,link=URL"
  --force              Re-scrape items that already have a live price
  --skip-browser       Skip Tier 2 Playwright browser fallback
  --resume             Checkpoint progress to cache so interrupted runs resume cleanly
  --ttl <duration>     Cache TTL, e.g. "12h", "30m", "2d" (default: "12h")
  --cache <path>       Path to scrape cache JSON (default: .santas-helper-cache.json when --resume)
  --retailers <path>   Path to retailers.json trust/caution/blocked config
  --history <path>     Price history JSON path (default: "price-history.json")
  --no-history         Disable price history snapshot & diffing
  --dry-run            Preview scrape plan without fetching or writing files`,

    plan: `Usage: santas-helper plan <inputFile> [options]

Builds rule-aware tiered budget bundle tabs and a live-formula Overview dashboard.

Options:
  --output <file>      Output .xlsx path (default: <inputFile> for XLSX, <stem>_planned.xlsx for CSV/TSV)
  --config <file>      Bundle config JSON (auto-loads bundles.config.json if present and --budgets omitted)
  --budgets <list>     Comma-separated tier caps, e.g. "500,750,1000" (forces auto mode unless --config set)
  --include-shipping   Include parsed shipping costs in budget calculations
  --sheets <list>      Comma-separated sheet names to include (XLSX only)
  --map <pairs>        Header overrides, e.g. "livePrice=Cost,link=URL"
  --report <file>      Also write a Markdown report to <file>`,

    report: `Usage: santas-helper report <inputFile> [options]

Generates a Markdown summary of pricing coverage, price diffs, bundles, and caution items.

Options:
  --config <file>      Bundle config JSON (auto-loads bundles.config.json if present and --budgets omitted)
  --budgets <list>     Comma-separated tier caps, e.g. "500,750,1000"
  --include-shipping   Include parsed shipping costs in totals & bundles
  --sheets <list>      Comma-separated sheet names to include (XLSX only)
  --map <pairs>        Header overrides, e.g. "livePrice=Cost,link=URL"
  --history <file>     Price history JSON for drop/restock diffs (default: price-history.json if present)
  --output <file>      Also write the Markdown report to <file> (always prints to stdout)`,

    'export-gsheets': `Usage: santas-helper export-gsheets <inputFile> [options]

Exports Google Sheets batch-update JSON operations from a planned .xlsx workbook.

Options:
  --output <file>      Output JSON path (default: "gsheets-batch-update.json")
  --sheets <list>      Comma-separated category sheet names (auto-detected if omitted)
  --bundles <list>     Comma-separated bundle sheet names (auto-detected if omitted)
  --no-overview        Exclude the Overview dashboard tab from the batch export`,
  };

  if (cmd === 'secret-santa') {
    printSecretSantaHelp();
  } else if (helps[cmd]) {
    console.log(helps[cmd]);
  } else {
    printMainHelp();
  }
}

/**
 * Minimal zero-dependency CLI flag parser.
 * Supports `--flag value`, `--flag=value`, boolean flags, and positional args.
 */
function parseArgs(argv, booleanFlags = new Set()) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = token.slice(2);
        if (booleanFlags.has(key)) {
          flags[key] = true;
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
          flags[key] = argv[++i];
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith('-') && token.length === 2) {
      const short = token.slice(1);
      flags[short] = true;
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function parseList(val) {
  if (!val || typeof val !== 'string') return undefined;
  const items = val.split(',').map(s => s.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseBudgets(val) {
  if (!val || typeof val !== 'string') return undefined;
  const nums = val
    .split(',')
    .map(s => Number(s.trim().replace(/[$,]/g, '')))
    .filter(n => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  return nums.length > 0 ? nums : undefined;
}

function parseMapOverrides(val) {
  if (!val || typeof val !== 'string') return {};
  const map = {};
  for (const pair of val.split(',')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!key || !rawVal) continue;
    map[key] = /^\d+$/.test(rawVal) ? Number(rawVal) : rawVal;
  }
  return map;
}

function defaultScrapeOutput(inputFile) {
  const ext = path.extname(inputFile).toLowerCase();
  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
    return inputFile;
  }
  const dir = path.dirname(inputFile);
  const stem = path.basename(inputFile, ext);
  return path.join(dir, `${stem}_updated${ext || '.xlsx'}`);
}

function defaultPlanOutput(inputFile) {
  const ext = path.extname(inputFile).toLowerCase();
  if (ext === '.xlsx' || ext === '.xlsm') {
    return inputFile;
  }
  const dir = path.dirname(inputFile);
  const stem = path.basename(inputFile, ext);
  return path.join(dir, `${stem}_planned.xlsx`);
}

function loadJsonFile(filePath) {
  const resolved = path.resolve(filePath);
  const text = fs.readFileSync(resolved, 'utf8');
  return JSON.parse(text);
}

/**
 * Decide whether to load a bundle config JSON or use auto-generated bundles.
 */
function resolveBundleConfig(flags) {
  if (flags.config) {
    const resolved = path.resolve(flags.config);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Bundle config file not found: ${resolved}`);
    }
    return loadJsonFile(resolved);
  }

  // If --budgets was explicitly provided without --config, run auto mode
  if (flags.budgets) {
    return null;
  }

  const defaultCfgPath = path.resolve('bundles.config.json');
  if (fs.existsSync(defaultCfgPath)) {
    return loadJsonFile(defaultCfgPath);
  }

  return null;
}

/**
 * Solve bundles from either a bundle config object or automatic default bundles.
 */
function solveAllBundles(items, config, { budgets, includeShipping }) {
  if (config && Array.isArray(config.bundles) && config.bundles.length > 0) {
    const globalOpts = {
      tiers: budgets || config.tiers || DEFAULT_TIERS,
      excludeSoldOut: config.excludeSoldOut !== undefined ? config.excludeSoldOut : true,
      includeShipping: includeShipping !== undefined ? includeShipping : Boolean(config.includeShipping),
      priorityWeights: config.priorityWeights,
    };
    return config.bundles.map(bCfg => ({
      ...solveTieredBundle(items, bCfg, globalOpts),
      description: bCfg.description || bCfg.subtitle || '',
    }));
  }

  const tiers = budgets || DEFAULT_TIERS;
  return generateDefaultAutoBundles(items, tiers, {
    includeShipping: Boolean(includeShipping),
    excludeSoldOut: true,
  });
}

/**
 * Adapt `solveTieredBundle` outputs into the `{ name, tiers: [{ cap, spent, remaining, itemCount, p1Count }] }`
 * structure expected by `generateMarkdownReport`.
 */
function adaptBundlesForReport(solvedBundles) {
  return (solvedBundles || []).map(bundle => {
    const rows = Array.isArray(bundle.rows) ? bundle.rows : [];
    const tierTotals = Array.isArray(bundle.tierTotals) ? bundle.tierTotals : [];
    const seenLabels = new Set();

    const tiers = tierTotals.map(t => {
      seenLabels.add(t.label);
      const cumulativeRows = rows.filter(r => seenLabels.has(r.tier));
      const p1Count = cumulativeRows.filter(r => normalizePriority(r.priority) === 1).length;
      return {
        cap: t.cap,
        label: t.label,
        spent: t.total,
        remaining: t.remaining,
        itemCount: t.count,
        p1Count,
      };
    });

    return {
      name: bundle.name,
      subtitle: bundle.subtitle,
      tiers,
    };
  });
}

/**
 * Build a fresh ExcelJS workbook from CSV/TSV ItemRecords so `plan` can emit a full
 * formatted `.xlsx` workbook with source data, Overview, and bundle tabs.
 */
function createWorkbookFromItems(sheetName, items) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName || 'Wishlist');

  const headers = [
    'Category',
    'Item',
    'Priority',
    'Est. Max Price',
    'Live Price',
    'Link',
    'Notes',
    'Rule',
  ];
  const r1 = ws.getRow(1);
  headers.forEach((h, idx) => {
    const cell = r1.getCell(idx + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  });

  items.forEach((it, idx) => {
    const r = ws.getRow(idx + 2);
    r.getCell(1).value = it.category || '';
    if (it.link) {
      r.getCell(2).value = { text: it.item || '', hyperlink: it.link };
      r.getCell(2).font = { color: { argb: 'FF2563EB' }, underline: true };
    } else {
      r.getCell(2).value = it.item || '';
    }
    r.getCell(3).value = it.priority === 'Unranked' ? '' : it.priority;
    if (it.estPrice !== null && it.estPrice !== undefined) {
      r.getCell(4).value = Number(it.estPrice);
      r.getCell(4).numFmt = '$#,##0.00';
    }
    if (it.livePrice !== null && it.livePrice !== undefined) {
      r.getCell(5).value = Number(it.livePrice);
      r.getCell(5).numFmt = '$#,##0.00';
    }
    r.getCell(6).value = it.link || '';
    r.getCell(7).value = it.notes || '';
    r.getCell(8).value = it.groupRule || '';
  });

  ws.columns = [
    { width: 18 },
    { width: 42 },
    { width: 10 },
    { width: 15 },
    { width: 14 },
    { width: 40 },
    { width: 32 },
    { width: 24 },
  ];

  return { workbook: wb, categorySheetNames: [ws.name] };
}

function formatBundleSummaryLine(bundle) {
  const parts = bundle.tierTotals.map(t => `$${t.cap}=$${t.total.toFixed(2)} (${t.count})`);
  return `  - ${bundle.name}: ${parts.join(' | ')}`;
}

// ---------------------------------------------------------------------------
// Subcommands
// ---------------------------------------------------------------------------

async function cmdInit(argv) {
  const { flags } = parseArgs(argv, new Set(['force', 'help', 'h']));
  if (flags.help || flags.h) {
    printCommandHelp('init');
    return;
  }

  const targetDir = path.resolve(typeof flags.dir === 'string' ? flags.dir : '.');
  const force = Boolean(flags.force);
  fs.mkdirSync(targetDir, { recursive: true });

  const starterCsv = [
    'Category,Item,Priority,Est. Max Price,Live Price,Link,Notes,Rule',
    'Clothes,Example Hoodie,1,60.00,45.00,https://example.com/hoodie,"In Stock",Set: Cozy',
    'Clothes,Example Sweatpants,2,55.00,40.00,https://example.com/sweats,"In Stock",Set: Cozy',
    'Toys,Example Blaster,1,50.00,39.99,https://example.com/blaster,"In Stock",',
    'Toys,Extra Darts Pack,2,15.00,12.99,https://example.com/darts,"In Stock",Requires: Example Blaster',
    '',
  ].join('\n');

  const starterBundlesConfig = {
    tiers: [250, 500, 750],
    excludeSoldOut: true,
    includeShipping: false,
    bundles: [
      {
        name: 'Best Value Mix',
        subtitle: 'Balanced Priority + Sale Discounts + Set Cohesion',
        mode: 'auto',
        preferValue: true,
        preferSets: true,
      },
      {
        name: 'Priority 1 Focus',
        subtitle: 'Highest-Priority Must-Haves First',
        mode: 'auto',
        priorityWeights: { 1: 12.0, 2: 2.0, 3: 0.5, Unranked: 0.25 },
        preferSets: true,
      },
    ],
  };

  const starterRetailers = {
    trusted: [
      'amazon.com',
      'bestbuy.com',
      'walmart.com',
      'target.com',
      'lego.com',
    ],
    caution: {
      'ebay.com': 'Peer-to-peer marketplace — verify seller feedback',
      'depop.com': 'Peer-to-peer marketplace — verify seller feedback',
    },
    blocked: {},
  };

  const bundlesFileName =
    fs.existsSync(path.join(targetDir, 'bundles.config.json')) && !force
      ? 'bundles.config.example.json'
      : 'bundles.config.json';

  const filesToWrite = [
    { name: 'wishlist.csv', content: starterCsv },
    { name: bundlesFileName, content: JSON.stringify(starterBundlesConfig, null, 2) + '\n' },
    { name: 'retailers.json', content: JSON.stringify(starterRetailers, null, 2) + '\n' },
  ];

  console.log(`Initializing Santa's Helper in ${targetDir}:`);
  for (const file of filesToWrite) {
    const dest = path.join(targetDir, file.name);
    if (fs.existsSync(dest) && !force) {
      console.log(`  [skip]   ${file.name} (already exists; pass --force to overwrite)`);
      continue;
    }
    fs.writeFileSync(dest, file.content, 'utf8');
    console.log(`  [create] ${file.name}`);
  }
}

async function cmdScrape(argv) {
  const { positionals, flags } = parseArgs(
    argv,
    new Set(['force', 'skip-browser', 'resume', 'dry-run', 'no-history', 'help', 'h'])
  );
  if (flags.help || flags.h) {
    printCommandHelp('scrape');
    return;
  }

  const inputFile = positionals[0] || flags.input;
  if (!inputFile) {
    console.error('Error: Missing <inputFile>. Run "santas-helper scrape --help" for usage.');
    process.exit(1);
  }

  const sheets = parseList(flags.sheets);
  const mapOverrides = parseMapOverrides(flags.map);
  const outputPath = flags.output ? path.resolve(flags.output) : path.resolve(defaultScrapeOutput(inputFile));
  const force = Boolean(flags.force);
  const skipBrowser = Boolean(flags['skip-browser']);
  const resume = Boolean(flags.resume);
  const dryRun = Boolean(flags['dry-run']);
  const ttl = typeof flags.ttl === 'string' ? flags.ttl : '12h';
  const cachePath = typeof flags.cache === 'string'
    ? path.resolve(flags.cache)
    : resume
      ? path.resolve('.santas-helper-cache.json')
      : null;

  let retailerConfigPath = null;
  if (typeof flags.retailers === 'string') {
    retailerConfigPath = path.resolve(flags.retailers);
  } else if (fs.existsSync(path.resolve('retailers.json'))) {
    retailerConfigPath = path.resolve('retailers.json');
  }

  const useHistory = !flags['no-history'];
  const historyPath = useHistory
    ? path.resolve(typeof flags.history === 'string' ? flags.history : 'price-history.json')
    : null;

  const loaded = await loadSpreadsheet(inputFile, { sheets, mapOverrides });
  console.log(`Loaded ${loaded.items.length} item(s) from ${loaded.filePath} (${loaded.format.toUpperCase()})`);

  const { resultsMap, stats } = await scrapeItems(loaded.items, {
    force,
    skipBrowser,
    resume,
    ttl,
    cachePath,
    retailerConfigPath,
    dryRun,
    onProgress: ({ phase, index, total, item, result }) => {
      const priceStr = result?.price !== null && result?.price !== undefined
        ? `$${Number(result.price).toFixed(2)}`
        : 'N/A';
      const noteStr = result?.note ? ` [${result.note}]` : '';
      console.log(`[${index}/${total}] ${phase.toUpperCase().padEnd(10)} ${item.id} ${priceStr}${noteStr} - ${item.item}`);
    },
  });

  // Merge updated prices/notes into items for history diffing
  const mergedItems = loaded.items.map(item => {
    const res = resultsMap.get(item.id);
    if (!res) return item;
    const notes = res.note || item.notes;
    const livePrice = res.price !== null && res.price !== undefined ? Number(res.price) : item.livePrice;
    const shipping = res.shipping ? Number(res.shipping) : parseShippingFromNote(notes);
    return {
      ...item,
      livePrice,
      notes,
      shipping,
      inStock: isItemInStock(notes),
    };
  });

  if (historyPath) {
    const prevHistory = loadPriceHistory(historyPath);
    const diffs = computePriceDiffs(prevHistory, mergedItems);

    const diffCount =
      diffs.drops.length +
      diffs.increases.length +
      diffs.restocks.length +
      diffs.newlySoldOut.length;

    if (diffCount > 0) {
      console.log('\nPrice & Stock Changes:');
      for (const d of diffs.drops) {
        console.log(`  [DROP]     ${d.item}: $${d.previousPrice.toFixed(2)} -> $${d.currentPrice.toFixed(2)} (${d.deltaPct}%)`);
      }
      for (const r of diffs.restocks) {
        const p = r.currentPrice !== null ? ` ($${r.currentPrice.toFixed(2)})` : '';
        console.log(`  [RESTOCK]  ${r.item}${p}`);
      }
      for (const s of diffs.newlySoldOut) {
        console.log(`  [SOLD OUT] ${s.item}`);
      }
      for (const inc of diffs.increases) {
        console.log(`  [INCREASE] ${inc.item}: $${inc.previousPrice.toFixed(2)} -> $${inc.currentPrice.toFixed(2)} (+${inc.deltaPct}%)`);
      }
    }

    if (!dryRun) {
      const updatedHistory = recordSnapshot(prevHistory, mergedItems);
      savePriceHistory(historyPath, updatedHistory);
      console.log(`Recorded price history snapshot -> ${historyPath}`);
    }
  }

  if (dryRun) {
    console.log(
      `\nDry run complete | Total: ${stats.total} | Skipped: ${stats.skipped} | Cached: ${stats.cached} | Would fetch: ${stats.total - stats.skipped - stats.cached}`
    );
    return;
  }

  const saved = await saveSpreadsheet(loaded, outputPath, resultsMap);
  console.log(
    `\nSaved ${saved.outputPath} (${saved.format.toUpperCase()}) | Updated: ${stats.updated} | Cached: ${stats.cached} | Skipped: ${stats.skipped} | Blocked: ${stats.blocked} | Failed: ${stats.failed}`
  );
}

async function cmdPlan(argv) {
  const { positionals, flags } = parseArgs(
    argv,
    new Set(['include-shipping', 'help', 'h'])
  );
  if (flags.help || flags.h) {
    printCommandHelp('plan');
    return;
  }

  const inputFile = positionals[0] || flags.input;
  if (!inputFile) {
    console.error('Error: Missing <inputFile>. Run "santas-helper plan --help" for usage.');
    process.exit(1);
  }

  const sheets = parseList(flags.sheets);
  const mapOverrides = parseMapOverrides(flags.map);
  const budgets = parseBudgets(flags.budgets);
  const includeShipping = flags['include-shipping'] ? true : undefined;
  const outputPath = path.resolve(flags.output || defaultPlanOutput(inputFile));

  const config = resolveBundleConfig(flags);
  const bundleNames = config?.bundles?.map(b => b.name).filter(Boolean) || [];

  const loaded = await loadSpreadsheet(inputFile, { sheets, mapOverrides, bundleNames });
  const effectiveIncludeShipping =
    includeShipping !== undefined ? includeShipping : Boolean(config?.includeShipping);

  const solvedBundles = solveAllBundles(loaded.items, config, {
    budgets,
    includeShipping: effectiveIncludeShipping,
  });

  let wb;
  let categorySheetNames;

  if (loaded.format === 'xlsx') {
    wb = loaded.workbook;
    categorySheetNames = Object.keys(loaded.sheetMeta);

    // Remove legacy single-budget tabs if present
    for (const oldName of LEGACY_BUDGET_TABS) {
      const existing = wb.getWorksheet(oldName);
      if (existing) wb.removeWorksheet(existing.id);
    }

    // Ensure item cells with links remain hyperlinked on source category sheets
    for (const sheetName of categorySheetNames) {
      const ws = wb.getWorksheet(sheetName);
      const meta = loaded.sheetMeta[sheetName];
      if (!ws || !meta || meta.colMap.item === null) continue;
      for (const it of loaded.items) {
        if (it.sheet !== sheetName || !it.item || !it.link) continue;
        const cell = ws.getRow(it.row).getCell(meta.colMap.item + 1);
        if (cell.value && typeof cell.value === 'object' && (cell.value.formula || cell.value.sharedFormula)) {
          continue;
        }
        cell.value = { text: it.item, hyperlink: it.link };
        cell.font = { ...(cell.font || {}), color: { argb: 'FF2563EB' }, underline: true };
      }
    }
  } else {
    const created = createWorkbookFromItems(loaded.sheetName || 'Wishlist', loaded.items);
    wb = created.workbook;
    categorySheetNames = created.categorySheetNames;
  }

  for (const bundle of solvedBundles) {
    const info = writeTieredBundleSheet(wb, bundle, { includeShipping: effectiveIncludeShipping });
    bundle.sheetName = info.sheetName;
  }

  writeOverviewSheet(wb, categorySheetNames, solvedBundles);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await wb.xlsx.writeFile(outputPath);

  console.log(`Planned ${solvedBundles.length} tiered bundle(s) from ${loaded.filePath}:`);
  for (const bundle of solvedBundles) {
    console.log(formatBundleSummaryLine(bundle));
  }
  console.log(`\nSaved ${outputPath}`);

  if (flags.report) {
    const reportPath = path.resolve(flags.report);
    const md = generateMarkdownReport({
      items: loaded.items,
      solvedBundles: adaptBundlesForReport(solvedBundles),
      includeShipping: effectiveIncludeShipping,
    });
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, md, 'utf8');
    console.log(`Wrote Markdown report -> ${reportPath}`);
  }
}

async function cmdReport(argv) {
  const { positionals, flags } = parseArgs(
    argv,
    new Set(['include-shipping', 'help', 'h'])
  );
  if (flags.help || flags.h) {
    printCommandHelp('report');
    return;
  }

  const inputFile = positionals[0] || flags.input;
  if (!inputFile) {
    console.error('Error: Missing <inputFile>. Run "santas-helper report --help" for usage.');
    process.exit(1);
  }

  const sheets = parseList(flags.sheets);
  const mapOverrides = parseMapOverrides(flags.map);
  const budgets = parseBudgets(flags.budgets);
  const includeShipping = flags['include-shipping'] ? true : undefined;

  const config = resolveBundleConfig(flags);
  const bundleNames = config?.bundles?.map(b => b.name).filter(Boolean) || [];

  const loaded = await loadSpreadsheet(inputFile, { sheets, mapOverrides, bundleNames });
  const effectiveIncludeShipping =
    includeShipping !== undefined ? includeShipping : Boolean(config?.includeShipping);

  const solvedBundles = solveAllBundles(loaded.items, config, {
    budgets,
    includeShipping: effectiveIncludeShipping,
  });

  let diffs = null;
  const historyCandidate = typeof flags.history === 'string'
    ? path.resolve(flags.history)
    : fs.existsSync(path.resolve('price-history.json'))
      ? path.resolve('price-history.json')
      : null;

  if (historyCandidate && fs.existsSync(historyCandidate)) {
    const prevHistory = loadPriceHistory(historyCandidate);
    diffs = computePriceDiffs(prevHistory, loaded.items);
  }

  const md = generateMarkdownReport({
    items: loaded.items,
    solvedBundles: adaptBundlesForReport(solvedBundles),
    diffs,
    includeShipping: effectiveIncludeShipping,
  });

  process.stdout.write(md);

  if (flags.output) {
    const outPath = path.resolve(flags.output);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, md, 'utf8');
    console.error(`\nWrote Markdown report -> ${outPath}`);
  }
}

async function cmdExportGSheets(argv) {
  const { positionals, flags } = parseArgs(
    argv,
    new Set(['no-overview', 'help', 'h'])
  );
  if (flags.help || flags.h) {
    printCommandHelp('export-gsheets');
    return;
  }

  const inputFile = positionals[0] || flags.input;
  if (!inputFile) {
    console.error('Error: Missing <inputFile>. Run "santas-helper export-gsheets --help" for usage.');
    process.exit(1);
  }

  const outPath = path.resolve(flags.output || positionals[1] || 'gsheets-batch-update.json');
  const categorySheets = parseList(flags.sheets);
  const bundleSheets = parseList(flags.bundles);
  const includeOverview = !flags['no-overview'];

  const { workbook } = await readXlsxWorkbook(path.resolve(inputFile));
  const { opCount, outPath: written } = exportGSheetsBatchFile(workbook, outPath, {
    categorySheets,
    bundleSheets,
    includeOverview,
  });

  console.log(`Exported ${opCount} Google Sheets batch ops to ${written}`);
}

// ---------------------------------------------------------------------------
// Main Dispatch
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printMainHelp();
    return;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(getVersion());
    return;
  }

  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'init':
      await cmdInit(rest);
      break;
    case 'scrape':
      await cmdScrape(rest);
      break;
    case 'plan':
      await cmdPlan(rest);
      break;
    case 'report':
      await cmdReport(rest);
      break;
    case 'export-gsheets':
      await cmdExportGSheets(rest);
      break;
    case 'secret-santa':
      await cmdSecretSanta(rest);
      break;
    default:
      console.error(`Unknown command: "${cmd}"\n`);
      printMainHelp();
      process.exit(1);
  }
}

main().catch(err => {
  console.error(`Error: ${err?.message || err}`);
  process.exit(1);
});
