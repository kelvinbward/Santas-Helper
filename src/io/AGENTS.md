# `src/io/` Agent Guide

## Purpose
Multi-format spreadsheet ingestion and export (`.xlsx`, `.xlsm`, `.csv`, `.tsv`).

## Files
- `column-mapper.mjs`: Case-insensitive header alias detection, `--map` overrides, and summary-sheet filtering. **Mirrored to `docs/lib/column-mapper.mjs`.**
- `csv-adapter.mjs`: RFC 4180 CSV/TSV parser and serializer with BOM handling and delimiter auto-detection. **Mirrored to `docs/lib/csv-adapter.mjs`.**
- `xlsx-adapter.mjs`: Node-only `exceljs` workbook reader/writer preserving hyperlinks, styles, and formulas.
- `index.mjs`: Unified `loadSpreadsheet` / `saveSpreadsheet` facade.

## Testing
- Covered by `test/io.test.mjs`. Verify roundtrip fidelity (formulas, hyperlinks, quoting) after any edit.
