# Santa's Helper (`santas-helper`)

**Santa's Helper** is a multi-format wishlist price scraper, rule-aware tiered budget planner, and browser-based gift planner. Bring any `.xlsx`, `.csv`, or `.tsv` wishlist to automatically track live prices and stock status, build balanced budget bundles across custom spending tiers, generate Markdown reports, or plan interactively in the browser with zero server setup.

## What It Does

- **CLI Toolkit (`bin/santas-helper.mjs`)**:
  - **Live Price & Stock Scraper**: Two-tier fetcher (fast Shopify JSON / HTTP metadata with optional Playwright browser fallback), resume checkpoints, TTL caching, and retailer trust/caution/blocked rules.
  - **Rule-Aware Tiered Budget Planner**: Generates cumulative tiered bundles (e.g. `$250 / $500 / $750` or `$500 / $750 / $1,000`) plus a live-formula `Overview` dashboard in `.xlsx`, respecting `Set:`, `Requires:`, and `Pick 1:` rules.
  - **Price History & Markdown Reports**: Tracks historical snapshots in `price-history.json` to highlight price drops, restocks, and newly sold-out items.
  - **Google Sheets Export**: Emits batch-update JSON (`export-gsheets`) for syncing planned workbooks into Google Sheets.
- **GitHub Pages Web Planner (`docs/`)**:
  - A lightweight, client-side interactive planner that runs 100% in your browser. Drop in any `.xlsx`, `.csv`, or `.tsv` file to inspect items, toggle shipping, adjust budget tiers, and explore bundles with zero data leaving your machine.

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

## Privacy Note

Your personal wishlists and local tracking data stay private by default. The repository `.gitignore` excludes:

- `/*.xlsx` (root spreadsheets, while keeping `templates/*.xlsx` and `test/fixtures/*.xlsx` tracked)
- `bundles.config.json`
- `retailers.json`
- `.santas-helper-cache.json`
- `price-history.json`
- `report.md`
- `gsheets-batch-*.json`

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
