/**
 * RFC-4180 CSV / TSV parser, serializer, and update applier for Santa's Helper.
 * Pure zero-dependency ESM — self-contained browser mirror of `src/io/csv-adapter.mjs`.
 */

import {
  normalizeDomain,
  normalizePriority,
  parseShippingFromNote,
  isItemInStock,
} from './contracts.mjs';
import { detectColumns } from './column-mapper.mjs';

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function detectDelimiter(text) {
  let commas = 0;
  let tabs = 0;
  let inQuotes = false;
  let seenContent = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      seenContent = true;
    } else if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (seenContent) break;
    } else if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === '\t') tabs++;
      if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
        seenContent = true;
      }
    } else {
      seenContent = true;
    }
  }

  return tabs > commas && tabs > 0 ? '\t' : ',';
}

function parseRecords(text, delimiter) {
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  return records;
}

export function parsePrice(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Number(val.toFixed(2)) : null;
  }
  const str = String(val).trim();
  if (!str) return null;
  const cleaned = str.replace(/,/g, '');
  const match = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = parseFloat(match[0]);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
}

export function detectCurrency(raw) {
  if (typeof raw !== 'string') return 'USD';
  const s = raw.trim();
  if (/\bCAD\b|C\$/i.test(s)) return 'CAD';
  if (/\bAUD\b|A\$/i.test(s)) return 'AUD';
  if (/\bEUR\b|€/i.test(s)) return 'EUR';
  if (/\bGBP\b|£/i.test(s)) return 'GBP';
  if (/\bJPY\b|¥/i.test(s)) return 'JPY';
  return 'USD';
}

export function parseDelimitedText(text, delimiter = null, sheetName = 'Wishlist', overrides = {}) {
  const clean = stripBom(String(text ?? ''));
  const resolvedDelimiter = delimiter || detectDelimiter(clean);
  const allRecords = parseRecords(clean, resolvedDelimiter);

  const headerIdx = allRecords.findIndex(r => r.some(cell => cell.trim() !== ''));
  if (headerIdx === -1) {
    const emptyColMap = detectColumns([], overrides);
    return {
      headers: [],
      colMap: emptyColMap,
      items: [],
      rows: [],
      delimiter: resolvedDelimiter,
    };
  }

  const headers = allRecords[headerIdx].map(h => h.trim());
  const rows = allRecords.slice(headerIdx + 1);
  const colMap = detectColumns(headers, overrides);

  const items = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row.some(cell => cell.trim() !== '')) continue;

    const getCell = idx => (idx !== null && idx >= 0 && idx < row.length ? row[idx].trim() : '');

    const itemName = getCell(colMap.item);
    const link = getCell(colMap.link);
    if (!itemName && !link) continue;

    const rowNum = headerIdx + 2 + i;
    const rawEst = getCell(colMap.estPrice);
    const rawLive = getCell(colMap.livePrice);
    const notes = getCell(colMap.notes);

    items.push({
      id: `${sheetName}!R${rowNum}`,
      sheet: sheetName,
      row: rowNum,
      category: getCell(colMap.category),
      item: itemName,
      priority: normalizePriority(getCell(colMap.priority)),
      estPrice: parsePrice(rawEst),
      livePrice: parsePrice(rawLive),
      shipping: parseShippingFromNote(notes),
      currency: detectCurrency(rawLive || rawEst),
      inStock: isItemInStock(notes),
      link,
      domain: normalizeDomain(link),
      notes,
      groupRule: getCell(colMap.groupRule),
    });
  }

  return {
    headers,
    colMap,
    items,
    rows,
    delimiter: resolvedDelimiter,
  };
}

function formatField(value, delimiter) {
  const str = value === null || value === undefined ? '' : String(value);
  if (
    str.includes(delimiter) ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeDelimitedText(headers, rows, delimiter = ',') {
  const lines = [];
  if (Array.isArray(headers) && headers.length > 0) {
    lines.push(headers.map(h => formatField(h, delimiter)).join(delimiter));
  }
  if (Array.isArray(rows)) {
    for (const row of rows) {
      lines.push(row.map(cell => formatField(cell, delimiter)).join(delimiter));
    }
  }
  return lines.join('\n') + (lines.length > 0 ? '\n' : '');
}

function toEntries(updatesById) {
  if (!updatesById) return [];
  if (updatesById instanceof Map) return Array.from(updatesById.entries());
  if (typeof updatesById === 'object') return Object.entries(updatesById);
  return [];
}

function parseRowFromId(id) {
  const m = String(id).match(/!R(\d+)$/);
  return m ? Number(m[1]) : null;
}

export function applyUpdatesToCsvData(csvData, updatesById) {
  const { headers, colMap, rows, sheetName } = csvData;
  const entries = toEntries(updatesById);
  if (entries.length === 0) {
    return { headers, colMap, rows, updatedCount: 0 };
  }

  let needsLivePrice = false;
  let needsNotes = false;
  for (const [, upd] of entries) {
    if (!upd) continue;
    const price = upd.livePrice !== undefined ? upd.livePrice : upd.price;
    const notes = upd.notes !== undefined ? upd.notes : upd.note;
    if (price !== undefined && price !== null) needsLivePrice = true;
    if (notes !== undefined && notes !== null) needsNotes = true;
  }

  if (needsLivePrice && colMap.livePrice === null) {
    colMap.livePrice = headers.length;
    headers.push('Live Price');
  }
  if (needsNotes && colMap.notes === null) {
    colMap.notes = headers.length;
    headers.push('Notes');
  }

  const updatesByRow = new Map();
  for (const [id, upd] of entries) {
    if (!upd) continue;
    if (sheetName) {
      const prefix = `${sheetName}!R`;
      if (id.startsWith(prefix)) {
        const rowNum = Number(id.slice(prefix.length));
        if (Number.isInteger(rowNum)) updatesByRow.set(rowNum, upd);
        continue;
      }
    }
    const rowNum = Number.isInteger(upd.row) ? upd.row : parseRowFromId(id);
    if (rowNum !== null) {
      updatesByRow.set(rowNum, upd);
    }
  }

  let updatedCount = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    while (row.length < headers.length) {
      row.push('');
    }

    const rowNum = i + 2;
    const upd = updatesByRow.get(rowNum);
    if (!upd) continue;

    let touched = false;
    const price = upd.livePrice !== undefined ? upd.livePrice : upd.price;
    if (price !== undefined && price !== null && colMap.livePrice !== null) {
      const num = typeof price === 'number' ? price : parsePrice(price);
      if (num !== null) {
        row[colMap.livePrice] = num.toFixed(2);
        touched = true;
      }
    }

    const notes = upd.notes !== undefined ? upd.notes : upd.note;
    if (notes !== undefined && notes !== null && colMap.notes !== null) {
      row[colMap.notes] = String(notes);
      touched = true;
    }

    if (touched) updatedCount++;
  }

  return { headers, colMap, rows, updatedCount };
}
