/**
 * Backward-compatible thin wrapper for `npm run build-budgets`.
 * Delegates to `src/io` + `src/planner` with default `bundles.config.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_TIERS } from '../src/contracts.mjs';
import { loadSpreadsheet } from '../src/io/index.mjs';
import {
  solveTieredBundle,
  generateDefaultAutoBundles,
  writeTieredBundleSheet,
  writeOverviewSheet,
} from '../src/planner/index.mjs';

const LEGACY_BUDGET_TABS = ['Budget - $500', 'Budget - $750', 'Budget - $1000'];

export const BUNDLE_TABS = [];

function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    input: 'wishlist.xlsx',
    output: 'wishlist_planned.xlsx',
    config: 'bundles.config.json',
    includeShipping: false,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) opts.input = argv[++i];
    else if (argv[i] === '--output' && argv[i + 1]) opts.output = argv[++i];
    else if (argv[i] === '--config' && argv[i + 1]) opts.config = argv[++i];
    else if (argv[i] === '--include-shipping') opts.includeShipping = true;
  }
  return opts;
}

export async function buildBudgets(inputPath, outputPath, opts = {}) {
  const resolvedInput = path.resolve(inputPath || 'wishlist.xlsx');
  const resolvedOutput = path.resolve(outputPath || resolvedInput);
  const configPath = path.resolve(opts.config || 'bundles.config.json');

  const config = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
    : null;

  const bundleNames = config?.bundles?.map(b => b.name).filter(Boolean) || BUNDLE_TABS;
  const loaded = await loadSpreadsheet(resolvedInput, { bundleNames });
  const wb = loaded.workbook;
  const categorySheetNames = Object.keys(loaded.sheetMeta);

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

  const includeShipping = opts.includeShipping || Boolean(config?.includeShipping);
  const solvedBundles = config?.bundles?.length
    ? config.bundles.map(bCfg => ({
        ...solveTieredBundle(loaded.items, bCfg, {
          tiers: config.tiers || DEFAULT_TIERS,
          excludeSoldOut: config.excludeSoldOut !== undefined ? config.excludeSoldOut : true,
          includeShipping,
          priorityWeights: config.priorityWeights,
        }),
        description: bCfg.description || bCfg.subtitle || '',
      }))
    : generateDefaultAutoBundles(loaded.items, DEFAULT_TIERS, { includeShipping });

  for (const bundle of solvedBundles) {
    const info = writeTieredBundleSheet(wb, bundle, { includeShipping });
    bundle.sheetName = info.sheetName;
    const summary = bundle.tierTotals
      .map(t => `$${t.cap}=$${t.total.toFixed(2)} (${t.count})`)
      .join(' | ');
    console.log(`${bundle.name}: ${summary}`);
  }

  writeOverviewSheet(wb, categorySheetNames, solvedBundles);

  await wb.xlsx.writeFile(resolvedOutput);
  console.log(`\nSaved ${resolvedOutput}`);
  return solvedBundles;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs();
  buildBudgets(opts.input, opts.output, opts).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
