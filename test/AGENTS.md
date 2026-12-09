# `test/` Agent Guide

## Purpose
Automated test suite using Node's built-in test runner (`node --test test/*.test.mjs`).

## Files
- `io.test.mjs`: Column mapping, CSV/TSV roundtrip, and `.xlsx` read/write fidelity tests.
- `planner.test.mjs`: Rule parsing, auto solver, and penny-exact curated bundle regression tests.
- `reporting.test.mjs`: Price history diffing, Markdown report rendering, and Google Sheets batch export tests.
- `scraper.test.mjs`: TTL cache, retailer trust annotations, FX/JSON-LD/OG parsing, and dry-run scraper tests.
- `secret-santa.test.mjs`: Constraint solver, budget recommendations, Web Crypto ledger/reveal token roundtrip, email/`.eml` rendering, Blind vs. Admin privacy boundaries, and local server API tests.
- `fixtures/`: Small deterministic `.csv` and `.xlsx` test fixtures.

## Conventions
- Tests must be deterministic, fast, and require **zero live network access**.
- Clean up any temporary files created during tests (use `os.tmpdir()`).
