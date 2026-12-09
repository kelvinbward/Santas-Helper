# `src/scraper/` Agent Guide

## Purpose
Two-tier live price and stock-status scraper with resumable TTL caching and retailer trust checks.

## Files
- `shopify-detector.mjs`: Fast Tier-1 Shopify `/products/<handle>.json` fetcher.
- `http-structured.mjs`: Tier-1 HTTP JSON-LD, OpenGraph, and meta-tag price extractor with FX-to-USD conversion.
- `playwright-fallback.mjs`: Optional Tier-2 headless browser fallback via `playwright-core` for JS-rendered storefronts.
- `cache-manager.mjs`: Human-readable TTL parsing (`12h`, `30m`, `2d`) and `.santas-helper-cache.json` checkpointing.
- `retailer-trust.mjs`: Enforces `trusted`, `caution`, and `blocked` domain rules from `retailers.json`.
- `index.mjs`: Orchestrates scraping across tiers and records stats.

## Testing
- Covered by `test/scraper.test.mjs` (uses dry-run and cache fixtures to avoid live network calls in tests).
