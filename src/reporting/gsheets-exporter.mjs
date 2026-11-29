import fs from 'node:fs';
import path from 'node:path';
import { HEADER_ALIASES, SUMMARY_SHEET_PREFIXES } from '../contracts.mjs';

function sheetRef(name) {
  return /[^A-Za-z0-9_]/.test(name) ? `'${name.replace(/'/g, "''")}'` : name;
}

function colToLetter(colNum) {
  let n = colNum;
  let str = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    n = Math.floor((n - 1) / 26);
  }
  return str || 'A';
}

export function cellToSheetValue(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val.formula) return `=${val.formula}`;
    if (val.hyperlink) {
      const url = String(val.hyperlink).replace(/"/g, '""');
      const label = String(val.text || val.hyperlink).replace(/"/g, '""');
      return `=HYPERLINK("${url}","${label}")`;
    }
    if (Array.isArray(val.richText)) {
      return val.richText.map(r => r.text).join('');
    }
    if ('result' in val && val.result !== undefined) {
      return val.result === null ? '' : val.result;
    }
  }
  return val;
}

const ALL_HEADER_ALIASES = new Set(
  Object.values(HEADER_ALIASES)
    .flat()
    .map(h => h.toLowerCase())
);

function isSummaryPrefixed(name) {
  const lower = String(name || '').trim().toLowerCase();
  return SUMMARY_SHEET_PREFIXES.some(prefix => lower.startsWith(prefix));
}

function looksLikeCategorySheet(ws) {
  if (!ws || isSummaryPrefixed(ws.name)) return false;
  if (ws.rowCount === 0) return false;
  const headerRow = ws.getRow(1);
  if (!headerRow) return false;

  let matches = 0;
  headerRow.eachCell({ includeEmpty: false }, (cell) => {
    const raw = cell.value;
    const text = String(typeof raw === 'object' && raw?.richText
      ? raw.richText.map(r => r.text).join('')
      : (raw?.text ?? raw ?? '')).trim().toLowerCase();
    if (text && ALL_HEADER_ALIASES.has(text)) {
      matches++;
    }
  });
  return matches >= 2;
}

function looksLikeBundleSheet(ws) {
  if (!ws) return false;
  const lower = String(ws.name || '').trim().toLowerCase();
  if (
    lower === 'overview' ||
    lower === 'price history' ||
    lower.startsWith('wishlist cost analysis')
  ) {
    return false;
  }
  if (ws.rowCount === 0) return false;

  if (
    lower.startsWith('budget -') ||
    /\b(build|bundle|mix|tier|pack|kit)\b/i.test(lower)
  ) {
    return true;
  }

  // Fallback: check if row 1-3 mentions budget/tier/bundle/remaining and sheet has <= 8 populated cols
  const colCount = ws.actualColumnCount || ws.columnCount || 0;
  if (colCount > 0 && colCount <= 8) {
    let matched = false;
    for (let r = 1; r <= Math.min(3, ws.rowCount); r++) {
      const row = ws.getRow(r);
      row.eachCell({ includeEmpty: false }, (cell) => {
        const text = String(cellToSheetValue(cell.value) ?? '');
        if (/budget|tier|bundle|total spent|remaining/i.test(text)) {
          matched = true;
        }
      });
      if (matched) return true;
    }
  }

  return false;
}

/**
 * Auto-detect category and bundle sheet names from an ExcelJS Workbook.
 * @param {import('exceljs').Workbook} workbook
 * @returns {{ overviewSheet: string|null, categorySheets: string[], bundleSheets: string[] }}
 */
export function detectWorkbookSheets(workbook) {
  let overviewSheet = null;
  const categorySheets = [];
  const bundleSheets = [];

  for (const ws of workbook.worksheets || []) {
    const name = ws.name;
    if (name.trim().toLowerCase() === 'overview') {
      overviewSheet = name;
      continue;
    }
    if (looksLikeCategorySheet(ws)) {
      categorySheets.push(name);
    } else if (looksLikeBundleSheet(ws)) {
      bundleSheets.push(name);
    }
  }

  return { overviewSheet, categorySheets, bundleSheets };
}

/**
 * Build Google Sheets batch write operations from an ExcelJS Workbook.
 *
 * - Writes `Overview` dashboard (A1:<lastCol><lastRow>, at least A1:J20) when `includeOverview` is true.
 * - Writes narrow columns (`A`, `B` as `=HYPERLINK(...)`, `E`, `F`, `G`) on category tabs.
 * - Writes full `A1:F*` on every bundle tab.
 *
 * @param {import('exceljs').Workbook} workbook
 * @param {object} [options]
 * @param {string[]} [options.categorySheets]
 * @param {string[]} [options.bundleSheets]
 * @param {boolean} [options.includeOverview=true]
 * @returns {Array<{ op: 'write', range: string, data: any[][] }>}
 */
export function buildGSheetsBatchOps(
  workbook,
  { categorySheets, bundleSheets, includeOverview = true } = {}
) {
  const detected = detectWorkbookSheets(workbook);
  const catList = Array.isArray(categorySheets) ? categorySheets : detected.categorySheets;
  const bundleList = Array.isArray(bundleSheets) ? bundleSheets : detected.bundleSheets;

  const ops = [];

  // 0. Overview dashboard
  if (includeOverview) {
    const ovName = detected.overviewSheet || 'Overview';
    const ovWs = workbook.getWorksheet(ovName);
    if (ovWs) {
      const maxRow = Math.max(20, ovWs.rowCount || 0);
      const maxCol = Math.max(10, ovWs.columnCount || 0);
      const ovRows = [];
      for (let r = 1; r <= maxRow; r++) {
        const row = ovWs.getRow(r);
        const arr = [];
        for (let c = 1; c <= maxCol; c++) {
          arr.push(cellToSheetValue(row.getCell(c).value));
        }
        ovRows.push(arr);
      }
      const ref = sheetRef(ovWs.name);
      ops.push({
        op: 'write',
        range: `${ref}!A1:${colToLetter(maxCol)}${maxRow}`,
        data: ovRows,
      });
    }
  }

  // 1. Narrow writes (A, B, E, F, G) on category tabs
  for (const tabName of catList) {
    const ws = workbook.getWorksheet(tabName);
    if (!ws) continue;

    let maxDataRow = 1;
    ws.eachRow((row, rNum) => {
      if (rNum > 1 && row.getCell(2).value !== null && row.getCell(2).value !== undefined && row.getCell(2).value !== '') {
        maxDataRow = Math.max(maxDataRow, rNum);
      }
    });
    if (maxDataRow <= 1) continue;

    const colA = [];
    const colB = [];
    const colE = [];
    const colF = [];
    const colG = [];

    for (let r = 2; r <= maxDataRow; r++) {
      const row = ws.getRow(r);
      const valA = cellToSheetValue(row.getCell(1).value);
      const valB = cellToSheetValue(row.getCell(2).value);
      const rawE = row.getCell(5).value;
      const valE = typeof rawE === 'number' ? rawE : (rawE?.result ?? '');
      const rawF = row.getCell(6).value;
      const valF = typeof rawF === 'object' && rawF?.hyperlink ? rawF.hyperlink : (rawF ?? '');
      const rawG = row.getCell(7).value;
      const valG = rawG === null || rawG === undefined ? '' : (typeof rawG === 'object' ? cellToSheetValue(rawG) : rawG);

      colA.push([valA]);
      colB.push([valB]);
      colE.push([valE === null ? '' : valE]);
      colF.push([valF]);
      colG.push([valG]);
    }

    const ref = sheetRef(ws.name);
    ops.push({ op: 'write', range: `${ref}!A2:A${maxDataRow}`, data: colA });
    ops.push({ op: 'write', range: `${ref}!B2:B${maxDataRow}`, data: colB });
    ops.push({ op: 'write', range: `${ref}!E2:E${maxDataRow}`, data: colE });
    ops.push({ op: 'write', range: `${ref}!F2:F${maxDataRow}`, data: colF });
    ops.push({ op: 'write', range: `${ref}!G2:G${maxDataRow}`, data: colG });
  }

  // 2. Full A1:F* writes on every bundle tab
  for (const tabName of bundleList) {
    const ws = workbook.getWorksheet(tabName);
    if (!ws || ws.rowCount === 0) continue;

    const rows = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const arr = [];
      for (let c = 1; c <= 6; c++) {
        arr.push(cellToSheetValue(row.getCell(c).value));
      }
      rows.push(arr);
    }

    const ref = sheetRef(ws.name);
    ops.push({ op: 'write', range: `${ref}!A1:F${rows.length}`, data: rows });
  }

  return ops;
}

/**
 * Build Google Sheets batch ops and write them to a JSON file.
 *
 * @param {import('exceljs').Workbook} workbook
 * @param {string} outPath
 * @param {object} [opts]
 * @returns {{ opCount: number, outPath: string }}
 */
export function exportGSheetsBatchFile(workbook, outPath, opts = {}) {
  const ops = buildGSheetsBatchOps(workbook, opts);
  const resolved = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, JSON.stringify(ops, null, 2) + '\n', 'utf8');
  return { opCount: ops.length, outPath: resolved };
}
