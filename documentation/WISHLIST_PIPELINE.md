# Wishlist Scraping, Planning & Reporting Pipeline

This document describes the data pipeline for multi-format wishlist ingestion, two-tier live price/stock scraping, rule-aware tiered budget planning, and reporting.

## 1. End-to-End Wishlist Data Flow

```mermaid
flowchart LR
    INPUT[".xlsx / .csv / .tsv<br/>or Public Google Sheet"] --> IO["src/io/<br/>Header Auto-Detection & Parsing"]
    IO --> ITEMS["Canonical ItemRecord[]<br/>(src/contracts.mjs)"]
    ITEMS --> SCRAPE["src/scraper/<br/>2-Tier Price & Stock Scraper"]
    SCRAPE --> HIST["src/reporting/price-history.mjs<br/>Snapshots & Diffs"]
    ITEMS --> PLAN["src/planner/<br/>Rule Parser + Tiered Bundle Solver"]
    PLAN --> XLSX["Styled .xlsx Workbook<br/>(Overview + Budget Tabs)"]
    PLAN --> MD["Markdown Report<br/>(markdown-report.mjs)"]
    XLSX --> GS["Google Sheets Batch JSON<br/>(gsheets-exporter.mjs)"]
```

---

## 2. Two-Tier Scraper & Cache Decision Flow (`src/scraper/`)

```mermaid
flowchart TD
    ITEM["Wishlist Item URL"] --> TRUST{"Retailer Trust Check<br/>(retailers.json)"}
    TRUST -->|blocked| SKIP_BLK["Skip fetch & annotate WARNING"]
    TRUST -->|trusted / caution| CACHE{"Fresh in TTL Cache?<br/>(.santas-helper-cache.json)"}
    CACHE -->|Yes & not --force| HIT["Use cached price & stock"]
    CACHE -->|No| T1_SHOP{"Shopify storefront?<br/>(/products/HANDLE.json)"}
    T1_SHOP -->|Hit| PARSE["Normalize currency to USD<br/>& annotate caution if needed"]
    T1_SHOP -->|Miss| T1_HTTP["Tier 1: HTTP Fetch<br/>JSON-LD / OpenGraph / Meta tags"]
    T1_HTTP -->|Price found| PARSE
    T1_HTTP -->|JS-rendered / Miss| T2_FLAG{"--skip-browser?"}
    T2_FLAG -->|Yes| MISS["Record unresolved / keep existing"]
    T2_FLAG -->|No| T2_PW["Tier 2: Playwright Headless Browser"]
    T2_PW --> PARSE
    PARSE --> SAVE_CACHE["Checkpoint to TTL cache<br/>& record price-history.json"]
```

---

## 3. Rule-Aware Tiered Budget Solver (`src/planner/`)

```mermaid
flowchart TD
    RAW["ItemRecord[]"] --> FILTER["Filter Eligible Items<br/>- Must have numeric price<br/>- Exclude Sold Out (unless disabled)<br/>- Compute effective cost (+shipping if enabled)"]
    FILTER --> RULES["parseItemRules()<br/>Extract Set:, Requires:, Pick 1:<br/>from Rule column & inline Notes"]
    RULES --> PICK1["Resolve Pick 1: groups<br/>(keep highest priority, then lowest price)"]
    PICK1 --> DEPS["Group Requires: chains<br/>as atomic dependency units"]
    DEPS --> SCORE["Score units by:<br/>Priority weight + Sale value boost + Set: cohesion"]
    SCORE --> TIERS["Cumulative Tier Allocation<br/>(e.g. $250 -> $500 -> $750)<br/>Each tier builds cleanly on the previous tier"]
    TIERS --> OUT["Solved Bundles<br/>(Browser UI, .xlsx Overview/Tabs, Markdown Report)"]
```
