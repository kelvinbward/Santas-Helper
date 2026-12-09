# `src/reporting/` Agent Guide

## Purpose
Price history snapshots, Markdown report generation, and Google Sheets batch-update JSON export.

## Files
- `price-history.mjs`: Records scrape snapshots and computes price drops, increases, restocks, newly sold-out items, and all-time lows.
- `markdown-report.mjs`: Renders GitHub-flavored Markdown summaries of coverage, diffs, bundles, and caution items.
- `gsheets-exporter.mjs`: Emits narrow-column Google Sheets `batchUpdate` JSON payloads from planned `.xlsx` workbooks.
- `index.mjs`: Barrel exports.

## Testing
- Covered by `test/reporting.test.mjs`.
