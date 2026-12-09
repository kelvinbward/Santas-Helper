# `scripts/` Agent Guide

## Purpose
Legacy/convenience npm script wrappers around the `src/` library and CLI.

## Files
- `scrape-prices.mjs`: Invoked by `npm run scrape` / `npm run scrape:force`.
- `build-budget-tabs.mjs`: Invoked by `npm run build-budgets`.
- `export-gsheets-batch.mjs`: Invoked by `npm run export-gsheets`.

## Conventions
- Keep new user-facing commands inside `bin/santas-helper.mjs` (and `src/*/cli.mjs`) rather than adding standalone one-off scripts here.
