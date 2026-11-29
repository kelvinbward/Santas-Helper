import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import {
  detectColumns,
  isSummarySheet,
  parseDelimitedText,
  serializeDelimitedText,
  applyUpdatesToCsvData,
  loadSpreadsheet,
  saveSpreadsheet,
  getTextFromCell,
  getLinkFromCell,
} from '../src/io/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const SAMPLE_CSV = path.join(FIXTURES_DIR, 'sample.csv');
const SAMPLE_XLSX = path.join(FIXTURES_DIR, 'sample.xlsx');

describe('io: detectColumns', () => {
  it('maps standard wishlist headers accurately', () => {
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
    const colMap = detectColumns(headers);
    assert.deepEqual(colMap, {
      category: 0,
      item: 1,
      priority: 2,
      estPrice: 3,
      livePrice: 4,
      link: 5,
      notes: 6,
      groupRule: 7,
    });
  });

  it('maps common alias headers (URL, Cost, Product Name, Status)', () => {
    const headers = ['Store', 'Product Name', 'Rank', 'MSRP', 'Cost', 'URL', 'Status', 'Bundle Rule'];
    const colMap = detectColumns(headers);
    assert.equal(colMap.category, 0);
    assert.equal(colMap.item, 1);
    assert.equal(colMap.priority, 2);
    assert.equal(colMap.estPrice, 3);
    assert.equal(colMap.livePrice, 4);
    assert.equal(colMap.link, 5);
    assert.equal(colMap.notes, 6);
    assert.equal(colMap.groupRule, 7);
  });

  it('respects explicit --map overrides by header name and 0-based index', () => {
    const headers = ['CustomA', 'CustomB', 'CustomC', 'CustomD'];
    const colMap = detectColumns(headers, {
      item: 'CustomB',
      link: 3,
      livePrice: '2',
      category: 'customa',
    });
    assert.equal(colMap.category, 0);
    assert.equal(colMap.item, 1);
    assert.equal(colMap.livePrice, 2);
    assert.equal(colMap.link, 3);
    assert.equal(colMap.notes, null);
  });
});

describe('io: parseDelimitedText & serializeDelimitedText (CSV / TSV)', () => {
  it('parses UTF-8 BOM, quoted commas, and escaped double quotes in CSV', () => {
    const csv =
      '\uFEFFCategory,Item,Priority,Live Price,Link,Notes\n' +
      'Toys,"Figure, ""Deluxe"" Edition",1,$29.99,https://example.com/deluxe,"In Stock; +$5.00 shipping"\n' +
      'Clothes,"Hoodie, XL",2,45.50,https://example.com/hoodie,"Sold Out"\n';

    const parsed = parseDelimitedText(csv, null, 'CSV');
    assert.equal(parsed.delimiter, ',');
    assert.equal(parsed.items.length, 2);

    const [first, second] = parsed.items;
    assert.equal(first.id, 'CSV!R2');
    assert.equal(first.item, 'Figure, "Deluxe" Edition');
    assert.equal(first.livePrice, 29.99);
    assert.equal(first.shipping, 5);
    assert.equal(first.inStock, true);

    assert.equal(second.item, 'Hoodie, XL');
    assert.equal(second.livePrice, 45.5);
    assert.equal(second.inStock, false);

    // Roundtrip serialization preserves quoted commas and escaped quotes
    const serialized = serializeDelimitedText(parsed.headers, parsed.rows, ',');
    const reparsed = parseDelimitedText(serialized, ',', 'CSV');
    assert.equal(reparsed.items[0].item, 'Figure, "Deluxe" Edition');
    assert.equal(reparsed.items[1].item, 'Hoodie, XL');
  });

  it('auto-detects and roundtrips TSV', () => {
    const tsv =
      'Category\tProduct Name\tCost\tURL\tStatus\n' +
      'Tech\tUSB-C Hub\t19.95\thttps://example.com/hub\tIn Stock\n' +
      'Tech\tMechanical Keyboard\t89.00\thttps://example.com/kb\tIn Stock\n';

    const parsed = parseDelimitedText(tsv, null, 'TSV');
    assert.equal(parsed.delimiter, '\t');
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0].item, 'USB-C Hub');
    assert.equal(parsed.items[0].livePrice, 19.95);
    assert.equal(parsed.items[1].domain, 'example.com');

    const serialized = serializeDelimitedText(parsed.headers, parsed.rows, '\t');
    const reparsed = parseDelimitedText(serialized, null, 'TSV');
    assert.equal(reparsed.delimiter, '\t');
    assert.equal(reparsed.items.length, 2);
    assert.equal(reparsed.items[1].livePrice, 89);
  });

  it('handles missing Live Price and Notes columns and appends them on update', () => {
    const csv =
      'Item,URL\n' +
      'Mystery Widget,https://example.com/widget\n';

    const parsed = parseDelimitedText(csv, ',', 'Minimal');
    assert.equal(parsed.colMap.livePrice, null);
    assert.equal(parsed.colMap.notes, null);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].livePrice, null);
    assert.equal(parsed.items[0].notes, '');

    const updates = new Map([
      ['Minimal!R2', { price: 14.99, note: 'In Stock' }],
    ]);
    const updated = applyUpdatesToCsvData(
      { headers: parsed.headers, colMap: parsed.colMap, rows: parsed.rows, sheetName: 'Minimal' },
      updates
    );

    assert.equal(updated.updatedCount, 1);
    assert.ok(updated.headers.includes('Live Price'));
    assert.ok(updated.headers.includes('Notes'));

    const serialized = serializeDelimitedText(updated.headers, updated.rows, ',');
    const reparsed = parseDelimitedText(serialized, ',', 'Minimal');
    assert.equal(reparsed.items[0].livePrice, 14.99);
    assert.equal(reparsed.items[0].notes, 'In Stock');
  });
});

describe('io: loadSpreadsheet & saveSpreadsheet (.xlsx roundtrip)', () => {
  it('loads sample.xlsx, auto-skips Summary sheet, and matches sample.csv items', async () => {
    assert.equal(isSummarySheet('Summary'), true);
    assert.equal(isSummarySheet('Overview'), true);
    assert.equal(isSummarySheet('Wishlist'), false);

    const xlsxLoaded = await loadSpreadsheet(SAMPLE_XLSX);
    const csvLoaded = await loadSpreadsheet(SAMPLE_CSV);

    assert.equal(xlsxLoaded.format, 'xlsx');
    assert.deepEqual(Object.keys(xlsxLoaded.sheetMeta), ['Wishlist']);
    assert.equal(xlsxLoaded.items.length, csvLoaded.items.length);

    for (let i = 0; i < csvLoaded.items.length; i++) {
      assert.equal(xlsxLoaded.items[i].item, csvLoaded.items[i].item);
      assert.equal(xlsxLoaded.items[i].livePrice, csvLoaded.items[i].livePrice);
      assert.equal(xlsxLoaded.items[i].shipping, csvLoaded.items[i].shipping);
      assert.equal(xlsxLoaded.items[i].inStock, csvLoaded.items[i].inStock);
      assert.equal(xlsxLoaded.items[i].link, csvLoaded.items[i].link);
      assert.equal(xlsxLoaded.items[i].groupRule, csvLoaded.items[i].groupRule);
    }
  });

  it('roundtrips sample.xlsx with updates while preserving hyperlinks and formulas', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'santas-helper-io-'));
    const outPath = path.join(tmpDir, 'roundtrip.xlsx');

    try {
      const loaded = await loadSpreadsheet(SAMPLE_XLSX);
      const updates = new Map([
        ['Wishlist!R2', { price: 27.99, note: 'In Stock; Flash Sale' }],
      ]);

      const saveRes = await saveSpreadsheet(loaded, outPath, updates);
      assert.equal(saveRes.format, 'xlsx');
      assert.equal(saveRes.updatedCount, 1);

      // Re-open with ExcelJS directly to verify hyperlinks & formulas are intact
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(outPath);

      const ws = wb.getWorksheet('Wishlist');
      assert.ok(ws, 'Wishlist sheet should exist');

      // Updated row 2: price, notes, and preserved hyperlink on item cell
      assert.equal(ws.getRow(2).getCell(5).value, 27.99);
      assert.equal(ws.getRow(2).getCell(7).value, 'In Stock; Flash Sale');
      assert.equal(getTextFromCell(ws.getRow(2).getCell(2)), 'Sample Hoodie');
      assert.equal(getLinkFromCell(ws.getRow(2).getCell(2)), 'https://example.com/hoodie');

      // Unmodified row 5 still has its hyperlink
      assert.equal(getLinkFromCell(ws.getRow(5).getCell(2)), 'https://example.com/blaster');

      // Footer Total row formula preserved
      const totalLiveCell = ws.getRow(10).getCell(5);
      assert.equal(totalLiveCell.value?.formula, 'SUM(E2:E9)');

      // Summary sheet formulas preserved
      const sumWs = wb.getWorksheet('Summary');
      assert.ok(sumWs, 'Summary sheet should still exist');
      assert.equal(sumWs.getRow(2).getCell(2).value?.formula, 'COUNTA(Wishlist!B2:B9)');
      assert.equal(sumWs.getRow(3).getCell(2).value?.formula, 'SUM(Wishlist!E2:E9)');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
