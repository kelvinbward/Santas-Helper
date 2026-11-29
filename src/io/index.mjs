/**
 * Unified spreadsheet I/O dispatcher (.xlsx, .csv, .tsv) for Santa's Helper.
 * Node.js entry point; re-exports pure browser-safe helpers as well.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { detectColumns, isSummarySheet, normalizeHeader } from './column-mapper.mjs';
import {
  detectDelimiter,
  parseDelimitedText,
  serializeDelimitedText,
  applyUpdatesToCsvData,
  parsePrice,
  detectCurrency,
} from './csv-adapter.mjs';
import {
  readXlsxWorkbook,
  applyUpdatesToXlsx,
  writeXlsxWorkbook,
  getTextFromCell,
  getLinkFromCell,
} from './xlsx-adapter.mjs';

export {
  detectColumns,
  isSummarySheet,
  normalizeHeader,
  detectDelimiter,
  parseDelimitedText,
  serializeDelimitedText,
  applyUpdatesToCsvData,
  parsePrice,
  detectCurrency,
  readXlsxWorkbook,
  applyUpdatesToXlsx,
  writeXlsxWorkbook,
  getTextFromCell,
  getLinkFromCell,
};

/**
 * Read a CSV or TSV file from disk and parse into headers, colMap, rows, and ItemRecords.
 *
 * @param {string} filePath
 * @param {{
 *   delimiter?: string|null,
 *   sheetName?: string,
 *   mapOverrides?: Record<string, number|string>,
 *   overrides?: Record<string, number|string>,
 * }} [opts={}]
 */
export async function readCsvFile(filePath, opts = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const text = await fs.readFile(filePath, 'utf8');
  const delimiter = opts.delimiter ?? (ext === '.tsv' ? '\t' : null);
  const sheetName = opts.sheetName || path.basename(filePath, ext) || 'Wishlist';
  const overrides = opts.mapOverrides || opts.overrides || {};
  const parsed = parseDelimitedText(text, delimiter, sheetName, overrides);

  return {
    format: parsed.delimiter === '\t' ? 'tsv' : 'csv',
    filePath,
    sheetName,
    ...parsed,
  };
}

/**
 * Serialize and write CSV or TSV data to disk.
 *
 * @param {string} outputPath
 * @param {string[]} headers
 * @param {Array<Array<unknown>>} rows
 * @param {string} [delimiter]
 */
export async function writeCsvFile(outputPath, headers, rows, delimiter) {
  const ext = path.extname(outputPath).toLowerCase();
  const resolvedDelimiter = delimiter || (ext === '.tsv' ? '\t' : ',');
  const text = serializeDelimitedText(headers, rows, resolvedDelimiter);
  await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await fs.writeFile(outputPath, text, 'utf8');
  return outputPath;
}

/**
 * Load a wishlist spreadsheet (.xlsx, .csv, or .tsv) into a unified structure.
 *
 * @param {string} filePath
 * @param {{
 *   sheets?: string[],
 *   mapOverrides?: Record<string, number|string>,
 *   overrides?: Record<string, number|string>,
 *   bundleNames?: string[],
 *   delimiter?: string|null,
 *   sheetName?: string,
 * }} [opts={}]
 */
export async function loadSpreadsheet(filePath, opts = {}) {
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();

  if (ext === '.xlsx' || ext === '.xlsm') {
    const result = await readXlsxWorkbook(resolved, {
      sheets: opts.sheets,
      mapOverrides: opts.mapOverrides || opts.overrides || {},
      bundleNames: opts.bundleNames || [],
    });
    return {
      format: 'xlsx',
      filePath: resolved,
      ...result,
    };
  }

  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
    return readCsvFile(resolved, opts);
  }

  throw new Error(
    `Unsupported spreadsheet format "${ext || '(none)'}" for "${filePath}". Expected .xlsx, .csv, or .tsv.`
  );
}

/**
 * Apply optional updates and save a loaded spreadsheet back to disk (.xlsx, .csv, or .tsv).
 *
 * @param {Awaited<ReturnType<typeof loadSpreadsheet>>} loaded
 * @param {string} [outputPath]
 * @param {Map<string, object>|Record<string, object>|null} [updatesById=null]
 * @param {{ hyperlinkItems?: boolean, delimiter?: string }} [opts={}]
 */
export async function saveSpreadsheet(loaded, outputPath, updatesById = null, opts = {}) {
  const targetPath = path.resolve(outputPath || loaded.filePath);
  const targetExt = path.extname(targetPath).toLowerCase();

  if (loaded.format === 'xlsx') {
    let updatedCount = 0;
    if (updatesById) {
      const res = applyUpdatesToXlsx(loaded.workbook, loaded.sheetMeta, updatesById, {
        hyperlinkItems: opts.hyperlinkItems ?? true,
      });
      updatedCount = res.updatedCount;
    }
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await writeXlsxWorkbook(loaded.workbook, targetPath);
    return { outputPath: targetPath, format: 'xlsx', updatedCount };
  }

  if (loaded.format === 'csv' || loaded.format === 'tsv') {
    let updatedCount = 0;
    if (updatesById) {
      const res = applyUpdatesToCsvData(
        {
          headers: loaded.headers,
          colMap: loaded.colMap,
          rows: loaded.rows,
          sheetName: loaded.sheetName,
        },
        updatesById
      );
      updatedCount = res.updatedCount;
    }
    const delimiter =
      opts.delimiter || (targetExt === '.tsv' ? '\t' : targetExt === '.csv' ? ',' : loaded.delimiter || ',');
    await writeCsvFile(targetPath, loaded.headers, loaded.rows, delimiter);
    return {
      outputPath: targetPath,
      format: delimiter === '\t' ? 'tsv' : 'csv',
      updatedCount,
    };
  }

  throw new Error(`Unsupported loaded spreadsheet format "${loaded.format}".`);
}
