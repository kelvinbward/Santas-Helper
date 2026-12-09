# Santa's Helper (`santas-helper`)

**Santa's Helper** is a multi-format wishlist price scraper, rule-aware tiered budget planner, and browser-based gift planner. Bring any `.xlsx`, `.csv`, or `.tsv` wishlist to automatically track live prices and stock status, build balanced budget bundles across custom spending tiers, generate Markdown reports, or plan interactively in the browser with zero server setup.

## What It Does

- **CLI Toolkit (`bin/santas-helper.mjs`)**:
  - **Live Price & Stock Scraper**: Two-tier fetcher (fast Shopify JSON / HTTP metadata with optional Playwright browser fallback), resume checkpoints, TTL caching, and retailer trust/caution/blocked rules.
  - **Rule-Aware Tiered Budget Planner**: Generates cumulative tiered bundles (e.g. `$250 / $500 / $750` or `$500 / $750 / $1,000`) plus a live-formula `Overview` dashboard in `.xlsx`, respecting `Set:`, `Requires:`, and `Pick 1:` rules.
  - **Price History & Markdown Reports**: Tracks historical snapshots in `price-history.json` to highlight price drops, restocks, and newly sold-out items.
  - **Google Sheets Export**: Emits batch-update JSON (`export-gsheets`) for syncing planned workbooks into Google Sheets.
  - **Secret Santa Organizer (`secret-santa`)**: Constraint-aware matcher (households/couples, custom exclusions, prior-year history, no reciprocal pairs), wishlist-aware budget guidelines, selectable **Blind Mode** or **Trusted Admin ("Head Elf") Mode** with anonymous Q&A relay, AES-256-GCM sealed ledgers, and SMTP / Resend / `.eml` email support.
- **GitHub Pages Web App (`docs/`)**:
  - **Wishlist Budget Planner (`docs/index.html`)**: 100% client-side, zero-persistence planner for `.xlsx`, `.csv`, or `.tsv` wishlists.
  - **Secret Santa Organizer & Reveal (`docs/secret-santa.html`)**: 100% client-side, zero-persistence draw generator with self-contained encrypted `#reveal=...` links, `mailto:` / `.eml` distribution, and Head Elf Q&A relay.
- **Optional Local Docker Container (`Dockerfile`, `docker-compose.yml`)**:
  - Strictly for **local** use when you want persistent encrypted Secret Santa ledgers and live SMTP/Resend email dispatch from the browser UI (GitHub Pages remains 100% static with zero server persistence).

---

## Quickstart

Requires **Node.js 20+** (Node 22 recommended).

```bash
# 1. Install dependencies
npm install

# 2. Scaffold starter wishlist.csv, bundles.config.json, and retailers.json
npx santas-helper init

# 3. Scrape live prices & stock status (supports .xlsx, .csv, .tsv)
npx santas-helper scrape wishlist.csv --resume --ttl 12h

# 4. Build rule-aware tiered budget bundles + Overview tab (.xlsx)
npx santas-helper plan wishlist.csv --budgets 250,500,750

# 5. Generate a Markdown summary, price diff & bundle report
npx santas-helper report wishlist.csv --output report.md

# 6. (Optional) Export Google Sheets batch-update JSON from a planned workbook
npx santas-helper export-gsheets wishlist_planned.xlsx --output gsheets-batch-update.json
```

Starter templates are also available in [`templates/`](templates/):
- [`templates/wishlist-template.csv`](templates/wishlist-template.csv) — Generic CSV starter demonstrating `Set:`, `Requires:`, and `Pick 1:` rules.
- [`templates/wishlist-template.xlsx`](templates/wishlist-template.xlsx) — Styled Excel starter with a live-formula `Overview` tab and two category tabs (`Apparel`, `Gifts & Tech`).
- [`templates/bundles.config.example.json`](templates/bundles.config.example.json) — Example bundle config demonstrating both `mode: "auto"` and `mode: "curated"`.
- [`templates/retailers.example.json`](templates/retailers.example.json) — Example retailer safety rules (`trusted`, `caution`, `blocked`).

Run `npx santas-helper <command> --help` for full options on any command.

---

## Supported Spreadsheet Formats & Column Mapping

`santas-helper` works natively with:
- **Excel** (`.xlsx`, `.xlsm`) — multi-tab workbooks; summary tabs like `Overview`, `Summary`, and `Budget - ...` are automatically skipped when reading source items.
- **CSV / TSV** (`.csv`, `.tsv`, `.txt`) — delimiter auto-detected.

### Header Auto-Detection

Column headers are matched case-insensitively against common aliases:

| Canonical Field | Recognized Header Aliases |
| :--- | :--- |
| `category` | `Category`, `Group`, `Section`, `Store`, `Brand`, `Dept`, `Department` |
| `item` | `Item`, `Name`, `Product`, `Title`, `Description`, `Item Name`, `Product Name` |
| `priority` | `Priority`, `Prio`, `Rank`, `Importance` (`1`, `2`, `3`, or blank/`Unranked`) |
| `estPrice` | `Est. Max Price`, `Est Price`, `Budget`, `MSRP`, `Target Price`, `Max Price` |
| `livePrice` | `Live Price`, `Price`, `Current Price`, `USD`, `Cost`, `Sale Price` |
| `link` | `Link`, `URL`, `Product URL`, `Product Link`, `Href`, `Website` |
| `notes` | `Notes`, `Status`, `Stock`, `Availability`, `Comments`, `Note` |
| `groupRule` | `Rule`, `Group / Rule`, `Bundle Rule`, `Set`, `Combo` |

### Custom Header Override (`--map`)

If your spreadsheet uses custom column names or positions, override any field with `--map`:

```bash
npx santas-helper scrape my-list.csv --map "item=Gift Idea,livePrice=Current Cost,link=Store URL"
```

You can also target specific tabs in an `.xlsx` workbook with `--sheets "Apparel,Gifts & Tech"`.

---

## `Group / Rule` Syntax & Shipping

Add bundle rules in a dedicated `Rule` (or `Group / Rule`) column—or inline inside `Notes`—to keep related items together and avoid duplicates:

| Rule | Example | Behavior |
| :--- | :--- | :--- |
| **`Set: <name>`** | `Set: Loungewear` | Boosts set cohesion so matching pieces are prioritized together in auto bundles. |
| **`Requires: <target>`** | `Requires: Wireless Mechanical Keyboard` | Treats the item and its prerequisite as an atomic dependency—never selects an accessory without its base item. |
| **`Pick 1: <group>`** | `Pick 1: Headphones` | Mutually exclusive group—selects at most one colorway or variant (preferring higher priority, then lower price). |

### Shipping Costs (`--include-shipping`)

Notes containing shipping amounts such as `In Stock; +$8.00 ship` are parsed automatically. By default, bundle budgets use item prices only (`includeShipping: false`). Pass `--include-shipping` to `plan` or `report` (or set `"includeShipping": true` in `bundles.config.json`) to include parsed shipping costs in all tier calculations.

---

## Price History, Caching & Retailer Safety

- **Resumable Scraping & TTL Cache**: Pass `--resume` and `--ttl <duration>` (e.g. `12h`, `30m`, `2d`) to checkpoint scrape progress into `.santas-helper-cache.json`. Interrupted runs pick up where they left off without re-fetching fresh items. Use `--force` to refresh items that already have a live price, or `--skip-browser` for fast HTTP-only scraping.
- **Price History & Diffs**: Every scrape records a snapshot in `price-history.json` (disable with `--no-history`). Subsequent runs and `santas-helper report` automatically surface **price drops**, **price increases**, **restocks**, and **newly sold-out** items.
- **Retailer Safety (`retailers.json`)**: Classify domains into three tiers (see [`templates/retailers.example.json`](templates/retailers.example.json)):
  - `trusted`: Known reliable retailers.
  - `caution`: Marketplaces or overseas sellers flagged with a warning note in reports (e.g. eBay, Depop, AliExpress).
  - `blocked`: High-risk domains skipped during scraping and flagged with an explanation.

---

## Secret Santa (`santas-helper secret-santa`)

Run constraint-aware Secret Santa gift exchanges with wishlist integration, budget guidelines, email support, and your choice of anonymity model.

### Anonymity Modes

- **Blind Mode (`"mode": "blind"`)**: Nobody—not even the organizer running the draw—sees who drew whom. Pairings are never printed to stdout or exposed in exported filenames, and each entry in `secret-santa.ledger.json` is encrypted with AES-256-GCM so you can still re-send a lost email (`secret-santa resend`) without peeking.
- **Trusted Admin / "Head Elf" Mode (`"mode": "admin"`)**: Designates a trusted coordinator who can unlock the encrypted admin manifest to verify assignments, attach late wishlist details, and act as an **anonymous Q&A relay** (forwarding a giver's question to their recipient without revealing the giver's identity, and relaying the reply back).

### CLI Workflow

```bash
# 1. Scaffold starter secret-santa.config.json
npx santas-helper secret-santa init

# 2. Validate participants, constraint feasibility, and wishlist-vs-budget fit
npx santas-helper secret-santa validate secret-santa.config.json

# 3. Run a dry-run draw and export ready-to-send .eml / .html previews
npx santas-helper secret-santa draw secret-santa.config.json --dry-run --export-eml secret-santa-out

# 4. Run a live draw and email every participant via SMTP or Resend API
npx santas-helper secret-santa draw secret-santa.config.json --send --reveal-base-url https://<user>.github.io/<repo>/secret-santa.html

# 5. Re-send one participant's email without re-rolling (safe in Blind Mode!)
npx santas-helper secret-santa resend secret-santa.ledger.json --to alice@example.com --passphrase "<key>" --send

# 6. Trusted Admin ("Head Elf") dashboard & anonymous Q&A relay
npx santas-helper secret-santa admin secret-santa.ledger.json --passphrase "<key>"
npx santas-helper secret-santa admin secret-santa.ledger.json --passphrase "<key>" --relay-question --from Alice --message "What sweater size do you wear?" --send
```

### Email Configuration (Local CLI & Local Docker Only)

Copy [`.env.example`](.env.example) to `.env` (gitignored) and configure either:
- **SMTP** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) — works with Gmail App Passwords, Outlook, Fastmail, etc.
- **Resend API** (`RESEND_API_KEY`, `SMTP_FROM`).

### GitHub Pages vs. Optional Local Docker Container

| Environment | Persistence | Email Delivery |
| :--- | :--- | :--- |
| **GitHub Pages (`docs/secret-santa.html`)** | **Zero persistence (100% static)** — runs in-memory in the browser; download/re-upload portable JSON configs & encrypted ledgers manually. `#reveal=...` links are self-contained encrypted URL fragments. | Client-side only (`mailto:` links, copyable reveal links, `.eml` downloads). |
| **Local Docker Container (`docker compose up`)** | **Local volume** (`./secret-santa-data:/app/data`) persisting encrypted ledgers & configs on your machine only. | Live **SMTP / Resend** email sending directly from the local UI or CLI. |

```bash
# Optional: run the local persistence & email container
cp .env.example .env
docker compose up --build
# Open http://127.0.0.1:8787/secret-santa.html
```

---

## Architectural Documentation

Detailed system architecture and Mermaid diagrams live in [`documentation/`](documentation/) (kept separate from `docs/`, which serves the static GitHub Pages web app):

- [`documentation/ARCHITECTURE.md`](documentation/ARCHITECTURE.md) — System overview, GitHub Pages vs. Local/Docker persistence boundaries, module dependency graph, and `src/` ↔ `docs/lib/` mirroring.
- [`documentation/SECRET_SANTA.md`](documentation/SECRET_SANTA.md) — Secret Santa draw flow, Blind vs. Trusted Admin ("Head Elf") sequence diagrams, Web Crypto `#reveal=` envelope, and constraint-satisfaction matcher.
- [`documentation/WISHLIST_PIPELINE.md`](documentation/WISHLIST_PIPELINE.md) — Multi-format I/O, two-tier price/stock scraper decision flow, and rule-aware tiered budget solver.

---

## Directory Structure & File Definitions

Every directory includes an `AGENTS.md` maintainability guide summarizing local conventions and invariants.

```text
.
├── AGENTS.md                        # Root architecture & privacy invariants guide
├── Dockerfile                       # Optional local-only Node 22 Alpine container for persistence & SMTP
├── docker-compose.yml               # Local Docker Compose stack mounting ./secret-santa-data:/app/data
├── .dockerignore                    # Excludes personal data, .env, and node_modules from Docker builds
├── .env.example                     # Safe template for local SMTP / Resend / passphrase env vars
├── package.json                     # ESM package manifest, scripts, and dependencies (exceljs, playwright-core, nodemailer)
├── bin/
│   ├── AGENTS.md                    # CLI entrypoint conventions
│   └── santas-helper.mjs            # Main CLI dispatcher (init, scrape, plan, report, export-gsheets, secret-santa)
├── src/
│   ├── AGENTS.md                    # Shared library & browser-mirroring rules
│   ├── contracts.mjs                # Canonical ItemRecord types, column aliases, defaults, FX rates
│   ├── io/
│   │   ├── AGENTS.md                # Spreadsheet I/O guide
│   │   ├── column-mapper.mjs        # Header auto-detection, --map overrides, summary-tab filtering
│   │   ├── csv-adapter.mjs          # RFC 4180 CSV/TSV parser & serializer
│   │   ├── xlsx-adapter.mjs         # ExcelJS .xlsx reader/writer preserving formulas & hyperlinks
│   │   └── index.mjs                # Unified loadSpreadsheet / saveSpreadsheet facade
│   ├── planner/
│   │   ├── AGENTS.md                # Budget planner guide
│   │   ├── rule-parser.mjs          # Parses Set:, Requires:, and Pick 1: directives
│   │   ├── bundle-solver.mjs        # Auto & curated cumulative tiered budget optimizer
│   │   ├── overview-builder.mjs     # Styled Excel budget tabs & live-formula Overview builder
│   │   └── index.mjs                # Planner barrel exports
│   ├── reporting/
│   │   ├── AGENTS.md                # Reporting & export guide
│   │   ├── price-history.mjs        # Historical price snapshots & drop/restock/OOS diffing
│   │   ├── markdown-report.mjs      # GitHub-flavored Markdown report generator
│   │   ├── gsheets-exporter.mjs     # Google Sheets batchUpdate JSON exporter
│   │   └── index.mjs                # Reporting barrel exports
│   ├── scraper/
│   │   ├── AGENTS.md                # Scraper & caching guide
│   │   ├── shopify-detector.mjs     # Tier-1 Shopify /products/<handle>.json fetcher
│   │   ├── http-structured.mjs      # Tier-1 JSON-LD / OpenGraph / meta-tag extractor & FX conversion
│   │   ├── playwright-fallback.mjs  # Tier-2 headless browser fallback via playwright-core
│   │   ├── cache-manager.mjs        # TTL parsing & resumable checkpoint cache
│   │   ├── retailer-trust.mjs       # trusted / caution / blocked retailer policy enforcement
│   │   └── index.mjs                # Two-tier scraper orchestrator
│   └── secret-santa/
│       ├── AGENTS.md                # Secret Santa engine & privacy invariants guide
│       ├── schema.mjs               # Canonical event config, budget presets, normalization & validation
│       ├── matcher.mjs              # CSPRNG + MCV backtracking constraint-satisfaction solver
│       ├── budget.mjs               # Wishlist-aware budget analyzer & gift-fit suggestions
│       ├── crypto.mjs               # Web Crypto AES-256-GCM sealed ledgers & #reveal= URL tokens
│       ├── email-renderer.mjs       # HTML, plain-text, RFC 5322 .eml, mailto:, and Q&A relay templates
│       ├── mailer.mjs               # Node-only SMTP (nodemailer), Resend API, and .eml export
│       ├── local-server.mjs         # Optional local-only HTTP server for Docker persistence & email
│       ├── cli.mjs                  # CLI handler for `santas-helper secret-santa <subcommand>`
│       └── index.mjs                # Secret Santa barrel exports
├── docs/                            # GitHub Pages static web app (100% client-side, zero persistence)
│   ├── AGENTS.md                    # Static GitHub Pages architecture guide
│   ├── index.html                   # Interactive Wishlist Budget Planner UI
│   ├── app.mjs                      # Wishlist Planner browser controller
│   ├── secret-santa.html            # Secret Santa Organizer, Head Elf Relay & #reveal= UI
│   ├── secret-santa.mjs             # Secret Santa browser controller (auto-detects optional local container)
│   ├── help.html                    # Friendly user guide covering both Wishlist Planner & Secret Santa
│   ├── styles.css                   # Shared Slate & Teal responsive stylesheet
│   └── lib/                         # Browser-safe ESM mirrors of src/ modules (including lib/secret-santa/)
├── documentation/                   # Architectural documentation & Mermaid diagrams
│   ├── AGENTS.md                    # Architecture docs & Mermaid maintenance guide
│   ├── ARCHITECTURE.md              # System boundaries, deployment diagram & module dependency map
│   ├── SECRET_SANTA.md              # Blind vs. Head Elf sequences, Web Crypto envelope & matcher flow
│   └── WISHLIST_PIPELINE.md         # 2-tier scraper, TTL cache & rule-aware tiered budget solver flows
├── scripts/
│   ├── AGENTS.md                    # Convenience script wrapper guide
│   ├── scrape-prices.mjs            # npm run scrape wrapper
│   ├── build-budget-tabs.mjs        # npm run build-budgets wrapper
│   └── export-gsheets-batch.mjs     # npm run export-gsheets wrapper
├── templates/
│   ├── AGENTS.md                    # Starter template guide
│   ├── wishlist-template.csv        # Starter CSV wishlist
│   ├── wishlist-template.xlsx       # Starter Excel wishlist workbook
│   ├── bundles.config.example.json  # Example bundle configuration
│   ├── retailers.example.json       # Example retailer safety rules
│   └── secret-santa.example.json    # Example 6-person Secret Santa event configuration
└── test/
    ├── AGENTS.md                    # Test suite guide
    ├── io.test.mjs                  # Spreadsheet I/O tests
    ├── planner.test.mjs             # Rule parser & bundle solver regression tests
    ├── reporting.test.mjs           # Price history, Markdown report & GSheets export tests
    ├── scraper.test.mjs             # Cache, retailer trust, structured parsing & dry-run tests
    ├── secret-santa.test.mjs        # Matcher, budget, crypto, email, privacy & local server tests
    └── fixtures/                    # Deterministic sample.csv and sample.xlsx fixtures
```

---

## Privacy Note

Your personal wishlists, Secret Santa rosters, and local tracking data stay private by default. The repository `.gitignore` excludes:

- `/*.xlsx` (root spreadsheets, while keeping `templates/*.xlsx` and `test/fixtures/*.xlsx` tracked)
- `bundles.config.json`
- `retailers.json`
- `.santas-helper-cache.json`
- `price-history.json`
- `report.md`
- `gsheets-batch-*.json`
- `.env` (SMTP / Resend credentials)
- `secret-santa.config.json`
- `secret-santa.ledger.json`
- `secret-santa-out/`
- `secret-santa-data/`

Double-check `git status` before committing if you store personal wishlists in subdirectories.

---

## GitHub Pages & Optional GitHub Actions Watcher

### Enable the Web Planner (GitHub Pages)

1. Push or fork this repository on GitHub.
2. Open **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, choose **`main`** and folder **`/docs`**, then click **Save**.
4. Visit your published Pages URL to open the interactive planner in the browser.

### Enable the Optional Price Watcher (GitHub Actions)

An optional workflow is included at [`.github/workflows/price-check.yml`](.github/workflows/price-check.yml):

1. It supports manual runs via **Actions → Wishlist Price Check → Run workflow** (with a `wishlist_file` input defaulting to `templates/wishlist-template.csv`).
2. It runs `npx santas-helper scrape <input> --skip-browser --resume --ttl 12h` and `npx santas-helper report <input> --output report.md`, then uploads `report.md` as a downloadable workflow artifact.
3. To run on a weekly schedule in your fork, uncomment the `schedule:` cron block in `.github/workflows/price-check.yml` and point the workflow at a tracked wishlist file (use a private fork if tracking a personal wishlist).

---

## License

This project is licensed under the **MIT License**. See [`LICENSE`](LICENSE) for details.
