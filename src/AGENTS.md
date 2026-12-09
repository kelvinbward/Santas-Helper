# `src/` Agent Guide

## Purpose
Core library modules powering both the Node.js CLI and (for pure ESM modules) the browser app in `docs/lib/`.

## Subdirectories & Files
- `contracts.mjs`: Canonical `ItemRecord` types, column aliases, priority/shipping parsers, and default tiers/FX rates. **Browser-safe — keep synced with `docs/lib/contracts.mjs`.**
- `io/`: Spreadsheet readers/writers (`.xlsx`, `.csv`, `.tsv`) and header auto-detection.
- `planner/`: Rule parser (`Set:`, `Requires:`, `Pick 1:`), tiered bundle solver, and Excel Overview dashboard builder.
- `reporting/`: Price history diffing, Markdown report generation, and Google Sheets batch-update export.
- `scraper/`: Two-tier live price/stock fetcher (HTTP/Shopify JSON + Playwright fallback), TTL caching, and retailer trust rules.
- `secret-santa/`: Constraint-aware Secret Santa matcher, wishlist-aware budget advisor, Web Crypto sealing/reveal tokens, email renderer, mailer, CLI handler, and optional local-only server.

## Conventions
- Pure ESM (`.mjs`), Node 20+ standard library + minimal dependencies (`exceljs`, `playwright-core`, `nodemailer`).
- Modules intended for browser mirroring must have **zero Node-only imports** (use `globalThis.crypto`, `fetch`, etc.).
