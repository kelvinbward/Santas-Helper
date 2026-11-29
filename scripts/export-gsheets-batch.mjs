/**
 * Backward-compatible thin wrapper for `npm run export-gsheets`.
 * Delegates to `src/io` + `src/reporting/gsheets-exporter.mjs`.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readXlsxWorkbook } from '../src/io/index.mjs';
import { exportGSheetsBatchFile } from '../src/reporting/gsheets-exporter.mjs';

function parseArgs(argv = process.argv.slice(2)) {
  let input = null;
  let output = null;
  let sheets;
  let bundles;
  let includeOverview = true;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) input = argv[++i];
    else if (a === '--output' && argv[i + 1]) output = argv[++i];
    else if (a === '--sheets' && argv[i + 1]) {
      sheets = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    } else if (a === '--bundles' && argv[i + 1]) {
      bundles = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    } else if (a === '--no-overview') {
      includeOverview = false;
    } else if (!a.startsWith('-')) {
      if (!input) input = a;
      else if (!output) output = a;
    }
  }

  return {
    input: path.resolve(input || 'wishlist_planned.xlsx'),
    output: path.resolve(output || 'gsheets-batch-update.json'),
    categorySheets: sheets,
    bundleSheets: bundles,
    includeOverview,
  };
}

export async function exportGSheets(opts = parseArgs()) {
  const { workbook } = await readXlsxWorkbook(opts.input);
  const { opCount, outPath } = exportGSheetsBatchFile(workbook, opts.output, {
    categorySheets: opts.categorySheets,
    bundleSheets: opts.bundleSheets,
    includeOverview: opts.includeOverview,
  });
  console.log(`Exported ${opCount} Google Sheets batch ops to ${outPath}`);
  return { opCount, outPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  exportGSheets().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
