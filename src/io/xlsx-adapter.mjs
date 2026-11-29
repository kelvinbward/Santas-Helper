/**
 * Excel (.xlsx) workbook reader, updater, and writer for Santa's Helper.
 * Node.js only (uses `exceljs`).
 */

import ExcelJS from 'exceljs';
import {
  normalizeDomain,
  normalizePriority,
  parseShippingFromNote,
  isItemInStock,
} from '../contracts.mjs';
import { detectColumns, isSummarySheet, normalizeHeader } from './column-mapper.mjs';
import { parsePrice, detectCurrency } from './csv-adapter.mjs';

const SUMMARY_ROW_REGEX = /^(?:grand\s+|sub)?total\b/i;

/**
 * Extract display text from an ExcelJS cell (handles hyperlinks, richText, formulas).
 * @param {import('exceljs').Cell|undefined} cell
 * @returns {string}
 */
export function getTextFromCell(cell) {
  if (!cell) return '';
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) {
      return v.richText.map(r => r.text ?? '').join('');
    }
    if (v.text !== undefined) {
      if (v.text && typeof v.text === 'object' && Array.isArray(v.text.richText)) {
        return v.text.richText.map(r => r.text ?? '').join('');
      }
      return String(v.text);
    }
    if (v.result !== undefined) {
      if (v.result && typeof v.result === 'object' && v.result.error) return '';
      return String(v.result);
    }
    if (v.error) return '';
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
}

/**
 * Extract a URL hyperlink from an ExcelJS cell.
 * @param {import('exceljs').Cell|undefined} cell
 * @returns {string}
 */
export function getLinkFromCell(cell) {
  if (!cell) return '';
  const v = cell.value;
  if (!v) return '';
  if (typeof v === 'object') {
    if (typeof v.hyperlink === 'string' && v.hyperlink.trim()) {
      return v.hyperlink.trim();
    }
    if (typeof v.result === 'string' && /^https?:\/\//i.test(v.result.trim())) {
      return v.result.trim();
    }
    if (typeof v.text === 'string' && /^https?:\/\//i.test(v.text.trim())) {
      return v.text.trim();
    }
  }
  if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) {
    return v.trim();
  }
  return '';
}

/**
 * Extract a numeric price from an ExcelJS cell (handles numbers, formulas, formatted strings).
 * @param {import('exceljs').Cell|undefined} cell
 * @returns {number|null}
 */
function getNumericPriceFromCell(cell) {
  if (!cell) return null;
  const v = cell.value;
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    return Number.isFinite(v) ? Number(v.toFixed(2)) : null;
  }
  if (typeof v === 'object' && v.result !== undefined) {
    if (typeof v.result === 'number') {
      return Number.isFinite(v.result) ? Number(v.result.toFixed(2)) : null;
    }
    return parsePrice(v.result);
  }
  return parsePrice(getTextFromCell(cell));
}

/**
 * Check if an ExcelJS cell holds a formula.
 * @param {import('exceljs').Cell|undefined} cell
 * @returns {boolean}
 */
function isFormulaCell(cell) {
  const v = cell?.value;
  return Boolean(v && typeof v === 'object' && (v.formula || v.sharedFormula));
}

/**
 * Count how many canonical fields were detected in a ColumnMap.
 * @param {import('../contracts.mjs').ColumnMap} colMap
 * @returns {number}
 */
function countMatchedColumns(colMap) {
  return Object.values(colMap).filter(v => v !== null).length;
}

/**
 * Extract raw header text array from a worksheet row.
 * @param {import('exceljs').Worksheet} ws
 * @param {number} rowNum
 * @returns {string[]}
 */
function readRowTexts(ws, rowNum) {
  const row = ws.getRow(rowNum);
  const maxCol = Math.max(ws.columnCount || 0, row.cellCount || 0);
  const texts = [];
  for (let c = 1; c <= maxCol; c++) {
    texts.push(getTextFromCell(row.getCell(c)).trim());
  }
  return texts;
}

/**
 * Find the header row (1-based) and ColumnMap for a worksheet.
 * Prefers row 1 when it contains a valid header, otherwise scans rows 1..10.
 *
 * @param {import('exceljs').Worksheet} ws
 * @param {Record<string, number|string>} [mapOverrides={}]
 * @returns {{ headerRow: number, headers: string[], colMap: import('../contracts.mjs').ColumnMap } | null}
 */
function findSheetHeader(ws, mapOverrides = {}) {
  const scanLimit = Math.min(10, ws.rowCount || 0);
  if (scanLimit === 0) return null;

  let best = null;
  let bestScore = 0;

  for (let r = 1; r <= scanLimit; r++) {
    const headers = readRowTexts(ws, r);
    if (!headers.some(Boolean)) continue;

    const colMap = detectColumns(headers, mapOverrides);
    const hasCore = colMap.item !== null || colMap.link !== null;
    if (!hasCore) continue;

    const score = countMatchedColumns(colMap);
    // Row 1 with a clear item column wins immediately
    if (r === 1 && colMap.item !== null && score >= 2) {
      return { headerRow: 1, headers, colMap };
    }
    if (score > bestScore) {
      bestScore = score;
      best = { headerRow: r, headers, colMap };
    }
  }

  return best;
}

/**
 * Read an Excel (.xlsx) workbook and extract canonical ItemRecords from data sheets.
 *
 * @param {string} filePath
 * @param {{
 *   sheets?: string[],
 *   mapOverrides?: Record<string, number|string>,
 *   bundleNames?: string[],
 * }} [options={}]
 * @returns {Promise<{
 *   workbook: import('exceljs').Workbook,
 *   sheetMeta: Record<string, {
 *     name: string,
 *     headerRow: number,
 *     headers: string[],
 *     colMap: import('../contracts.mjs').ColumnMap,
 *     rowCount: number,
 *   }>,
 *   items: import('../contracts.mjs').ItemRecord[],
 * }>}
 */
export async function readXlsxWorkbook(filePath, { sheets, mapOverrides = {}, bundleNames = [] } = {}) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const requestedSet =
    Array.isArray(sheets) && sheets.length > 0
      ? new Set(sheets.map(normalizeHeader))
      : null;

  const sheetMeta = {};
  /** @type {import('../contracts.mjs').ItemRecord[]} */
  const items = [];

  for (const ws of workbook.worksheets) {
    if (requestedSet) {
      if (!requestedSet.has(normalizeHeader(ws.name))) continue;
    } else if (isSummarySheet(ws.name, bundleNames)) {
      continue;
    }

    const found = findSheetHeader(ws, mapOverrides);
    if (!found) continue;

    const { headerRow, headers, colMap } = found;
    sheetMeta[ws.name] = {
      name: ws.name,
      headerRow,
      headers,
      colMap,
      rowCount: ws.rowCount,
    };

    for (let rNum = headerRow + 1; rNum <= ws.rowCount; rNum++) {
      const row = ws.getRow(rNum);
      const cellAt = idx => (idx !== null && idx >= 0 ? row.getCell(idx + 1) : undefined);

      const itemCell = cellAt(colMap.item);
      const linkCell = cellAt(colMap.link);
      const itemName = getTextFromCell(itemCell).trim();
      const link = getLinkFromCell(linkCell) || getLinkFromCell(itemCell);

      if (!itemName && !link) continue;

      const estCell = cellAt(colMap.estPrice);
      const liveCell = cellAt(colMap.livePrice);

      // Skip footer total/subtotal rows that have no link and use formula sums
      if (
        !link &&
        SUMMARY_ROW_REGEX.test(itemName) &&
        (isFormulaCell(liveCell) || isFormulaCell(estCell))
      ) {
        continue;
      }

      const category = getTextFromCell(cellAt(colMap.category)).trim();
      const rawPriority = getTextFromCell(cellAt(colMap.priority)).trim();
      const notes = getTextFromCell(cellAt(colMap.notes)).trim();
      const groupRule = getTextFromCell(cellAt(colMap.groupRule)).trim();

      const estPrice = getNumericPriceFromCell(estCell);
      const livePrice = getNumericPriceFromCell(liveCell);
      const currency = detectCurrency(
        (liveCell?.numFmt && String(liveCell.numFmt)) ||
          getTextFromCell(liveCell) ||
          getTextFromCell(estCell)
      );

      items.push({
        id: `${ws.name}!R${rNum}`,
        sheet: ws.name,
        row: rNum,
        category,
        item: itemName,
        priority: normalizePriority(rawPriority),
        estPrice,
        livePrice,
        shipping: parseShippingFromNote(notes),
        currency,
        inStock: isItemInStock(notes),
        link,
        domain: normalizeDomain(link),
        notes,
        groupRule,
      });
    }
  }

  return { workbook, sheetMeta, items };
}

/**
 * Parse `sheetName` and 1-based `rowNum` from an ItemRecord id (`Sheet!R12`).
 * @param {string} id
 * @returns {{ sheet: string, row: number } | null}
 */
function parseItemId(id) {
  const m = String(id).match(/^(.+)!R(\d+)$/);
  if (!m) return null;
  return { sheet: m[1], row: Number(m[2]) };
}

/**
 * Normalize updatesById (Map or plain object) into [id, update] pairs.
 * @param {Map<string, object>|Record<string, object>|null|undefined} updatesById
 * @returns {Array<[string, Record<string, any>]>}
 */
function toEntries(updatesById) {
  if (!updatesById) return [];
  if (updatesById instanceof Map) return Array.from(updatesById.entries());
  if (typeof updatesById === 'object') return Object.entries(updatesById);
  return [];
}

/**
 * Ensure a column exists in a worksheet's header row and ColumnMap, appending it if missing.
 * @param {import('exceljs').Worksheet} ws
 * @param {{ headerRow: number, headers: string[], colMap: import('../contracts.mjs').ColumnMap }} meta
 * @param {'livePrice'|'notes'} field
 * @param {string} headerLabel
 * @returns {number} 0-based column index
 */
function ensureColumn(ws, meta, field, headerLabel) {
  if (meta.colMap[field] !== null) return meta.colMap[field];
  const newIdx = meta.headers.length;
  meta.headers.push(headerLabel);
  meta.colMap[field] = newIdx;
  const headerCell = ws.getRow(meta.headerRow).getCell(newIdx + 1);
  headerCell.value = headerLabel;
  headerCell.font = { bold: true };
  return newIdx;
}

/**
 * Apply live price, notes, and item hyperlink updates to an ExcelJS workbook in-place.
 * Keeps the `link` column intact and never alters summary/Overview formulas.
 *
 * @param {import('exceljs').Workbook} workbook
 * @param {Record<string, { headerRow: number, headers: string[], colMap: import('../contracts.mjs').ColumnMap }>} sheetMeta
 * @param {Map<string, object>|Record<string, object>} updatesById
 * @param {{ hyperlinkItems?: boolean }} [options={}]
 * @returns {{ updatedCount: number, workbook: import('exceljs').Workbook }}
 */
export function applyUpdatesToXlsx(
  workbook,
  sheetMeta,
  updatesById,
  { hyperlinkItems = true } = {}
) {
  const entries = toEntries(updatesById);
  let updatedCount = 0;

  for (const [id, upd] of entries) {
    if (!upd) continue;
    const parsed = parseItemId(id);
    const sheetName = upd.sheet || parsed?.sheet;
    const rowNum = Number.isInteger(upd.row) ? upd.row : parsed?.row;
    if (!sheetName || !rowNum) continue;

    const meta = sheetMeta?.[sheetName];
    const ws = workbook.getWorksheet(sheetName);
    if (!meta || !ws) continue;

    const row = ws.getRow(rowNum);
    let touched = false;

    const rawPrice = upd.livePrice !== undefined ? upd.livePrice : upd.price;
    if (rawPrice !== undefined && rawPrice !== null) {
      const numericPrice = typeof rawPrice === 'number' ? rawPrice : parsePrice(rawPrice);
      if (numericPrice !== null && Number.isFinite(numericPrice)) {
        const colIdx = ensureColumn(ws, meta, 'livePrice', 'Live Price');
        const cell = row.getCell(colIdx + 1);
        if (!isFormulaCell(cell)) {
          cell.value = Number(numericPrice.toFixed(2));
          cell.numFmt = '$#,##0.00';
          touched = true;
        }
      }
    }

    const rawNotes = upd.notes !== undefined ? upd.notes : upd.note;
    if (rawNotes !== undefined && rawNotes !== null) {
      const colIdx = ensureColumn(ws, meta, 'notes', 'Notes');
      const cell = row.getCell(colIdx + 1);
      if (!isFormulaCell(cell)) {
        cell.value = String(rawNotes);
        touched = true;
      }
    }

    if (hyperlinkItems && meta.colMap.item !== null) {
      const itemCell = row.getCell(meta.colMap.item + 1);
      const linkCell =
        meta.colMap.link !== null ? row.getCell(meta.colMap.link + 1) : undefined;
      const itemText = (upd.item ? String(upd.item) : getTextFromCell(itemCell)).trim();
      const link =
        (upd.link ? String(upd.link).trim() : '') ||
        getLinkFromCell(linkCell) ||
        getLinkFromCell(itemCell);

      if (itemText && link && !isFormulaCell(itemCell)) {
        itemCell.value = { text: itemText, hyperlink: link };
        itemCell.font = {
          ...(itemCell.font || {}),
          color: { argb: 'FF2563EB' },
          underline: true,
        };
      }
    }

    if (touched) updatedCount++;
  }

  return { updatedCount, workbook };
}

/**
 * Write an ExcelJS workbook to disk.
 * @param {import('exceljs').Workbook} workbook
 * @param {string} outputPath
 * @returns {Promise<string>}
 */
export async function writeXlsxWorkbook(workbook, outputPath) {
  await workbook.xlsx.writeFile(outputPath);
  return outputPath;
}
