# Santa's Helper — System Architecture

This document describes the overall architecture, deployment boundaries, and module layout of **Santa's Helper**.

## 1. Deployment & Persistence Boundary

Santa's Helper is designed around a strict separation between **100% static, zero-persistence GitHub Pages hosting** (`docs/`) and **local-only persistence & network automation** (Node.js CLI or optional local Docker container).

```mermaid
flowchart TD
    subgraph Browser["GitHub Pages Static Web App (docs/) — Zero Persistence"]
        UI_WL["Wishlist Planner (index.html + app.mjs)"]
        UI_SS["Secret Santa UI (secret-santa.html + secret-santa.mjs)"]
        UI_HELP["User Guide (help.html)"]
        LIB_BROWSER["Browser-Safe ESM Mirrors (docs/lib/)"]
        UI_WL --> LIB_BROWSER
        UI_SS --> LIB_BROWSER
    end

    subgraph Local["Local Machine / Optional Docker Container — Persistence & Network"]
        CLI["CLI Entrypoint (bin/santas-helper.mjs)"]
        SRV["Optional Local Server (src/secret-santa/local-server.mjs)"]
        SRC["Core Engine (src/)"]
        DATA[("Local Disk / Docker Volume<br/>(secret-santa-data/, cache, history)")]
        EXT["External Services<br/>(Retailers, SMTP / Resend API)"]

        CLI --> SRC
        SRV --> SRC
        SRC --> DATA
        SRC --> EXT
    end

    UI_SS -. "Optional probe: GET /api/secret-santa/health<br/>(gracefully absent on GitHub Pages)" .-> SRV
    SRC -. "Shared zero-dependency ESM modules<br/>mirrored to docs/lib/" .-> LIB_BROWSER
```

### Why `/docs` Stays Static
- GitHub Pages branch deployment serves `/docs` directly as static files with no backend runtime or database.
- All browser features (spreadsheet parsing, bundle optimization, Secret Santa matching, Web Crypto `#reveal=` links, and `.eml`/`mailto:` generation) run 100% client-side.
- When the exact same `docs/secret-santa.html` is served by the optional local Docker container (`docker compose up`), it detects `/api/secret-santa/health` and progressively unlocks local saving and live SMTP/Resend email dispatch.

---

## 2. Module Dependency Map

```mermaid
flowchart LR
    BIN["bin/santas-helper.mjs"]

    subgraph Core["src/"]
        CONTRACTS["contracts.mjs"]
        IO["io/<br/>(column-mapper, csv, xlsx)"]
        SCRAPER["scraper/<br/>(shopify, http, playwright, cache, trust)"]
        PLANNER["planner/<br/>(rule-parser, bundle-solver, overview)"]
        REPORT["reporting/<br/>(price-history, markdown, gsheets)"]
        SS["secret-santa/<br/>(schema, matcher, budget, crypto,<br/>email-renderer, mailer, cli, local-server)"]
    end

    BIN --> IO
    BIN --> SCRAPER
    BIN --> PLANNER
    BIN --> REPORT
    BIN --> SS

    IO --> CONTRACTS
    SCRAPER --> CONTRACTS
    PLANNER --> CONTRACTS
    REPORT --> CONTRACTS
    SS --> IO
```

---

## 3. Shared Browser-Safe Module Mirroring

To keep the GitHub Pages app zero-build (no bundler or transpiler required), pure zero-dependency ESM modules are mirrored from `src/` into `docs/lib/`:

| Source Module (`src/`) | Browser Mirror (`docs/lib/`) | Used By |
| :--- | :--- | :--- |
| `src/contracts.mjs` | `docs/lib/contracts.mjs` | Wishlist Planner |
| `src/io/column-mapper.mjs` | `docs/lib/column-mapper.mjs` | Wishlist Planner |
| `src/io/csv-adapter.mjs` | `docs/lib/csv-adapter.mjs` | Wishlist Planner & Secret Santa CSV import |
| `src/planner/rule-parser.mjs` | `docs/lib/rule-parser.mjs` | Wishlist Planner |
| `src/planner/bundle-solver.mjs` | `docs/lib/bundle-solver.mjs` | Wishlist Planner |
| `src/secret-santa/schema.mjs` | `docs/lib/secret-santa/schema.mjs` | Secret Santa UI |
| `src/secret-santa/matcher.mjs` | `docs/lib/secret-santa/matcher.mjs` | Secret Santa UI |
| `src/secret-santa/budget.mjs` | `docs/lib/secret-santa/budget.mjs` | Secret Santa UI |
| `src/secret-santa/crypto.mjs` | `docs/lib/secret-santa/crypto.mjs` | Secret Santa UI & Reveal View |
| `src/secret-santa/email-renderer.mjs` | `docs/lib/secret-santa/email-renderer.mjs` | Secret Santa UI |

Node-only modules (`xlsx-adapter.mjs`, `scraper/*`, `overview-builder.mjs`, `mailer.mjs`, `local-server.mjs`, `cli.mjs`) stay exclusively under `src/`.

---

## 4. Related Architectural Docs
- [Secret Santa Architecture & Privacy Model](./SECRET_SANTA.md)
- [Wishlist Scraping, Planning & Reporting Pipeline](./WISHLIST_PIPELINE.md)
