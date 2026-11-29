/**
 * ExcelJS tiered bundle tab & Overview dashboard builder for Santa's Helper (`santas-helper`).
 * Node.js-only module (uses ExcelJS workbook objects passed in by callers).
 */

import { DEFAULT_TIERS } from '../contracts.mjs';
import { tierLabel } from './bundle-solver.mjs';

const TIER_BG_PALETTE = [
  'FFFFFFFF', // Tier 1 (Core): White
  'FFFEF9C3', // Tier 2: Soft Yellow
  'FFE0F2FE', // Tier 3: Soft Sky Blue
  'FFDCFCE7', // Tier 4: Soft Green
  'FFF3E8FF', // Tier 5: Soft Purple
];

/**
 * Sanitize a string into a valid Excel worksheet name (<= 31 chars, no invalid characters).
 * @param {string} name
 * @returns {string}
 */
export function sanitizeSheetName(name) {
  const cleaned = String(name || 'Bundle')
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'Bundle').slice(0, 31).trim();
}

/**
 * Quote a worksheet name for use in Excel formulas when it contains spaces or special characters.
 * @param {string} name
 * @returns {string}
 */
export function quoteSheetRef(name) {
  const s = String(name || '');
  if (/[^A-Za-z0-9_]/.test(s)) {
    return `'${s.replace(/'/g, "''")}'`;
  }
  return s;
}

/**
 * Write a color-coded tiered bundle worksheet with live SUMIF formulas, frozen header row,
 * and hyperlinked Item names (Col C). Supports 1 to 5 (or more) tiers dynamically.
 *
 * For 3 tiers ([500, 750, 1000]), preserves exact legacy row geometry:
 *   Row 1: Banner
 *   Rows 2-4: Tier summary formulas (B2/F2, B3/F3, B4/F4)
 *   Row 6: Frozen table header
 *   Rows 7+: Item rows
 *
 * @param {import('exceljs').Workbook} wb
 * @param {ReturnType<import('./bundle-solver.mjs').solveTieredBundle>} solvedBundle
 * @param {{ includeShipping?: boolean }} [opts]
 * @returns {{ sheetName: string, headerRow: number, dataStartRow: number, lastRow: number, tierCount: number }}
 */
export function writeTieredBundleSheet(wb, solvedBundle, { includeShipping = false } = {}) {
  const sheetName = sanitizeSheetName(solvedBundle.name);
  const existing = wb.getWorksheet(sheetName);
  if (existing) wb.removeWorksheet(existing.id);

  const tiers = Array.isArray(solvedBundle.tiers) && solvedBundle.tiers.length > 0
    ? solvedBundle.tiers
    : DEFAULT_TIERS;
  const rows = Array.isArray(solvedBundle.rows) ? solvedBundle.rows : [];
  const tierCount = tiers.length;

  // Dynamic layout: Row 1 banner, Rows 2..(1+T) summary, Row (2+T) spacer, Row (3+T) header, Row (4+T)+ data
  const headerRowNum = 3 + tierCount;
  const dataStartRow = headerRowNum + 1;
  const lastRow = Math.max(dataStartRow, headerRowNum + rows.length);

  const ws = wb.addWorksheet(sheetName);
  ws.views = [{ state: 'frozen', ySplit: headerRowNum }];

  // Row 1: Banner
  ws.getCell('A1').value = solvedBundle.name || sheetName;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  ws.getCell('B1').value = solvedBundle.subtitle || '';
  ws.getCell('B1').font = { italic: true, size: 10, color: { argb: 'FFE2E8F0' } };
  for (let c = 1; c <= 6; c++) {
    ws.getRow(1).getCell(c).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' },
    };
  }

  // Rows 2..(1 + tierCount): Tiered Budget Summary with live SUMIF formulas
  const tierBgMap = new Map();
  tiers.forEach((cap, idx) => {
    const label = tierLabel(cap, idx);
    tierBgMap.set(label, TIER_BG_PALETTE[idx % TIER_BG_PALETTE.length]);

    const rowNum = 2 + idx;
    const capFormatted = Number(cap).toLocaleString('en-US');
    const summaryLabel = idx === 0
      ? `Core $${capFormatted} Total`
      : `Cumulative $${capFormatted} Total`;

    const totalFormula = idx === 0
      ? `SUMIF(A${dataStartRow}:A${lastRow},"${label}",E${dataStartRow}:E${lastRow})`
      : `B${rowNum - 1}+SUMIF(A${dataStartRow}:A${lastRow},"${label}",E${dataStartRow}:E${lastRow})`;

    const vals = [
      summaryLabel,
      { formula: totalFormula },
      'Budget Cap',
      Number(cap),
      'Remaining',
      { formula: `D${rowNum}-B${rowNum}` },
    ];

    const r = ws.getRow(rowNum);
    vals.forEach((v, cIdx) => {
      const cell = r.getCell(cIdx + 1);
      cell.value = v;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      if (cIdx % 2 === 0) cell.font = { bold: true };
      else cell.numFmt = '$#,##0.00';
    });
  });

  // Table Header Row (6 columns A-F, Item hyperlinked directly in Col C)
  const priceHeader = includeShipping ? 'Live Price (+Ship)' : 'Live Price';
  const headers = ['Tier', 'Source Tab', 'Item', 'Priority', priceHeader, 'Notes'];
  const headerRow = ws.getRow(headerRowNum);
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    cell.alignment = { vertical: 'middle', horizontal: idx === 3 || idx === 4 ? 'center' : 'left' };
  });

  // Data Rows
  rows.forEach((it, idx) => {
    const r = ws.getRow(dataStartRow + idx);
    r.getCell(1).value = it.tier;
    r.getCell(1).font = { bold: true };
    r.getCell(2).value = it.sheet || it.tab || it.category || '';

    if (it.link) {
      r.getCell(3).value = { text: it.item, hyperlink: it.link };
      r.getCell(3).font = { color: { argb: 'FF2563EB' }, underline: true };
    } else {
      r.getCell(3).value = it.item;
    }

    r.getCell(4).value = it.priority;
    r.getCell(4).alignment = { horizontal: 'center' };

    const priceVal = it.effectiveCost !== undefined && it.effectiveCost !== null
      ? Number(it.effectiveCost)
      : Number(it.livePrice || 0);
    r.getCell(5).value = priceVal;
    r.getCell(5).numFmt = '$#,##0.00';

    r.getCell(6).value = it.notes ?? it.note ?? '';

    const bg = tierBgMap.get(it.tier) || 'FFFFFFFF';
    for (let c = 1; c <= 6; c++) {
      r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
    }
  });

  ws.columns = [
    { width: 22 },
    { width: 17 },
    { width: 48 },
    { width: 10 },
    { width: includeShipping ? 17 : 13 },
    { width: 42 },
  ];

  return { sheetName, headerRow: headerRowNum, dataStartRow, lastRow, tierCount };
}

/**
 * Write or update the 3-section `Overview` dashboard worksheet:
 *   Section 1: Category Breakdown (A1:J*) with live cross-sheet formulas
 *   Section 2: Tiered Bundle Comparison wired to all bundle tabs via live formulas
 *   Section 3: Key Highlights & Reconciliation Notes
 *
 * @param {import('exceljs').Workbook} wb
 * @param {string[]} categorySheetNames
 * @param {Array<ReturnType<import('./bundle-solver.mjs').solveTieredBundle> & { description?: string, sheetName?: string }>} solvedBundles
 */
export function writeOverviewSheet(wb, categorySheetNames = [], solvedBundles = []) {
  let ws = wb.getWorksheet('Overview');
  if (!ws) {
    ws = wb.addWorksheet('Overview');
  } else {
    // Clear existing rows so stale cells from previous runs do not linger
    const maxRow = Math.max(ws.rowCount, 30);
    for (let r = 1; r <= maxRow; r++) {
      const row = ws.getRow(r);
      row.eachCell({ includeEmpty: false }, cell => {
        cell.value = null;
        cell.fill = { type: 'pattern', pattern: 'none' };
        cell.font = {};
      });
    }
  }

  const cats = Array.isArray(categorySheetNames) ? categorySheetNames : [];
  const bundles = Array.isArray(solvedBundles) ? solvedBundles : [];
  const tiers = bundles[0]?.tiers?.length ? bundles[0].tiers : DEFAULT_TIERS;

  // --- Section 1: Category Breakdown (A1:J*) ---
  const sec1Headers = [
    'Tab', 'Item Count', 'Est. Max Total', 'P1 Est. Total',
    'Live Total (All)', 'P1 Live Total (All)',
    'Priced', 'Sold Out', 'In-Stock Live Total', 'P1 In-Stock Total',
  ];
  const r1 = ws.getRow(1);
  sec1Headers.forEach((h, idx) => {
    const c = r1.getCell(idx + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    c.alignment = { horizontal: idx === 0 ? 'left' : 'center', vertical: 'middle' };
  });

  cats.forEach((name, idx) => {
    const rowNum = 2 + idx;
    const ref = quoteSheetRef(name);
    const r = ws.getRow(rowNum);
    r.getCell(1).value = name;
    r.getCell(1).font = { bold: true };
    r.getCell(2).value = { formula: `COUNTA(${ref}!B2:B1000)` };
    r.getCell(3).value = { formula: `SUM(${ref}!D2:D1000)` };
    r.getCell(4).value = { formula: `SUMIF(${ref}!C2:C1000, 1, ${ref}!D2:D1000)` };
    r.getCell(5).value = { formula: `SUM(${ref}!E2:E1000)` };
    r.getCell(6).value = { formula: `SUMIF(${ref}!C2:C1000, 1, ${ref}!E2:E1000)` };
    r.getCell(7).value = { formula: `COUNT(${ref}!E2:E1000)` };
    r.getCell(8).value = { formula: `COUNTIF(${ref}!G2:G1000, "*Sold Out*")` };
    r.getCell(9).value = { formula: `SUM(${ref}!E2:E1000)-SUMIF(${ref}!G2:G1000, "*Sold Out*", ${ref}!E2:E1000)` };
    r.getCell(10).value = {
      formula: `SUMIF(${ref}!C2:C1000, 1, ${ref}!E2:E1000)-SUMIFS(${ref}!E2:E1000, ${ref}!C2:C1000, 1, ${ref}!G2:G1000, "*Sold Out*")`,
    };
    for (const col of [3, 4, 5, 6, 9, 10]) r.getCell(col).numFmt = '$#,##0.00';
    for (const col of [2, 7, 8]) r.getCell(col).alignment = { horizontal: 'center' };
  });

  const gtRow = 2 + cats.length;
  const rGT = ws.getRow(gtRow);
  rGT.getCell(1).value = 'GRAND TOTAL';
  const sumCols = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  sumCols.forEach((colLetter, idx) => {
    const c = rGT.getCell(idx + 2);
    c.value = cats.length > 0
      ? { formula: `SUM(${colLetter}2:${colLetter}${gtRow - 1})` }
      : 0;
    if (['C', 'D', 'E', 'F', 'I', 'J'].includes(colLetter)) c.numFmt = '$#,##0.00';
    else c.alignment = { horizontal: 'center' };
  });
  for (let c = 1; c <= 10; c++) {
    rGT.getCell(c).font = { bold: true };
    rGT.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
  }

  // --- Section 2: Tiered Bundle Comparison ---
  const sec2BannerRow = gtRow + 2;
  const sec2HeaderRow = sec2BannerRow + 1;
  const tiersDisplay = tiers.map(t => `$${Number(t).toLocaleString('en-US')}`).join(' / ');

  const sec2Headers = ['Bundle Tab'];
  tiers.forEach((cap, idx) => {
    const capStr = Number(cap).toLocaleString('en-US');
    sec2Headers.push(idx === 0 ? `Core $${capStr}` : `Cumul. $${capStr}`);
    sec2Headers.push(`$${capStr} Left`);
  });
  sec2Headers.push('Total Items', 'P1 / P2 / P3', 'Best For');

  const sec2ColCount = Math.max(10, sec2Headers.length);

  const rBanner2 = ws.getRow(sec2BannerRow);
  rBanner2.getCell(1).value = `Tiered Bundle Comparison (${tiersDisplay})`;
  rBanner2.getCell(1).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
  for (let c = 1; c <= sec2ColCount; c++) {
    rBanner2.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  }

  const rHdr2 = ws.getRow(sec2HeaderRow);
  sec2Headers.forEach((h, idx) => {
    const c = rHdr2.getCell(idx + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    const isLeftAlign = idx === 0 || idx === sec2Headers.length - 1;
    c.alignment = { horizontal: isLeftAlign ? 'left' : 'center', vertical: 'middle' };
  });

  bundles.forEach((bundle, idx) => {
    const r = ws.getRow(sec2HeaderRow + 1 + idx);
    const tabName = sanitizeSheetName(bundle.sheetName || bundle.name);
    const ref = quoteSheetRef(tabName);
    const bTiers = bundle.tiers?.length ? bundle.tiers : tiers;
    const dataStart = 4 + bTiers.length;
    const dataEnd = Math.max(100, dataStart + (bundle.rows?.length || 0) + 10);

    r.getCell(1).value = bundle.name || tabName;
    r.getCell(1).font = { bold: true };

    let col = 2;
    tiers.forEach((_, tIdx) => {
      if (tIdx < bTiers.length) {
        r.getCell(col).value = { formula: `${ref}!B${2 + tIdx}` };
        r.getCell(col + 1).value = { formula: `${ref}!F${2 + tIdx}` };
      } else {
        r.getCell(col).value = null;
        r.getCell(col + 1).value = null;
      }
      r.getCell(col).numFmt = '$#,##0.00';
      r.getCell(col + 1).numFmt = '$#,##0.00';
      col += 2;
    });

    r.getCell(col).value = { formula: `COUNTA(${ref}!C${dataStart}:C${dataEnd})` };
    r.getCell(col).alignment = { horizontal: 'center' };

    r.getCell(col + 1).value = {
      formula: `COUNTIF(${ref}!D${dataStart}:D${dataEnd},1)&" / "&COUNTIF(${ref}!D${dataStart}:D${dataEnd},2)&" / "&COUNTIF(${ref}!D${dataStart}:D${dataEnd},3)`,
    };
    r.getCell(col + 1).alignment = { horizontal: 'center' };

    r.getCell(col + 2).value = bundle.description || bundle.subtitle || '';

    if (idx % 2 === 1) {
      for (let c = 1; c <= sec2ColCount; c++) {
        r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    }
  });

  // --- Section 3: Key Highlights & Reconciliation Notes ---
  const sec3BannerRow = sec2HeaderRow + bundles.length + 2;
  const rBanner3 = ws.getRow(sec3BannerRow);
  rBanner3.getCell(1).value = 'Key Highlights & Reconciliation Notes';
  rBanner3.getCell(1).font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
  for (let c = 1; c <= sec2ColCount; c++) {
    rBanner3.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
  }

  const insights = [
    [
      'Price Coverage',
      { formula: `G${gtRow}&" of "&B${gtRow}&" items priced ("&(B${gtRow}-G${gtRow})&" unpriced)"` },
    ],
    [
      'Live vs. Est. Max',
      { formula: `"$"&TEXT(C${gtRow}-E${gtRow},"#,##0.00")&" below original Est. Max total across priced items"` },
    ],
    [
      'Sold Out Excluded',
      { formula: `H${gtRow}&" items Sold Out ($"&TEXT(E${gtRow}-I${gtRow},"#,##0.00")&") — excluded from all ${bundles.length} bundle tab(s)"` },
    ],
    [
      'Rule-Aware Planner',
      `${bundles.length} tiered bundle(s) across ${tiersDisplay} — validated for Set / Requires / Pick 1 constraints.`,
    ],
  ];

  insights.forEach(([label, val], idx) => {
    const r = ws.getRow(sec3BannerRow + 1 + idx);
    r.getCell(1).value = label;
    r.getCell(1).font = { bold: true };
    r.getCell(2).value = val;
    for (let c = 1; c <= sec2ColCount; c++) {
      r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    }
  });

  // Column widths (dynamically sized for 1..5 tiers, matching original A-J for 3 tiers)
  const colWidths = [{ width: 30 }];
  for (let i = 0; i < tiers.length; i++) {
    colWidths.push({ width: 15 }, { width: 15 });
  }
  colWidths.push({ width: 12 }, { width: 19 }, { width: 46 });
  while (colWidths.length < 10) colWidths.push({ width: 16 });
  ws.columns = colWidths;

  return ws;
}
