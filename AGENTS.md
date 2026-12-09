# Santa's Helper — Repository Agent Guide

## Project Overview
`santas-helper` is a Node.js (`>=20`, pure ESM `"type": "module"`) toolkit and zero-backend GitHub Pages static web app (`docs/`) for:
1. Multi-format wishlist price scraping (`.xlsx`, `.csv`, `.tsv`)
2. Rule-aware tiered budget planning (`Set:`, `Requires:`, `Pick 1:`)
3. Secret Santa gift exchanges (constraints, budget guidelines, wishlists, Blind vs. Trusted Admin "Head Elf" modes, encrypted reveal links, and email support)

## Core Architectural Invariants
- **GitHub Pages is 100% static & zero-persistence**: Never assume a backend database or server exists on GitHub Pages. Everything under `docs/` must run purely in the browser.
- **Persistence & live SMTP/API email are strictly local-only**: Anything requiring persistent files or outbound email (`secret-santa.ledger.json`, SMTP via `nodemailer`, Resend API) runs only via the local CLI (`bin/santas-helper.mjs`) or the optional local Docker container (`Dockerfile` / `docker-compose.yml`).
- **Keep `src/` and `docs/lib/` in sync**: Pure zero-dependency ESM modules shared with the browser (`src/contracts.mjs`, `src/io/column-mapper.mjs`, `src/io/csv-adapter.mjs`, `src/planner/rule-parser.mjs`, `src/planner/bundle-solver.mjs`, and `src/secret-santa/{schema,matcher,budget,crypto,email-renderer}.mjs`) are mirrored in `docs/lib/`. Whenever you change a shared module in `src/`, update its mirror in `docs/lib/`.
- **Architectural docs**: Keep `docs/` strictly for the GitHub Pages static site (required by GitHub Pages branch deployment) and maintain architectural docs & Mermaid diagrams under `documentation/`.
- **Privacy**: Never commit personal wishlists, `.env`, `secret-santa.config.json`, `secret-santa.ledger.json`, or `secret-santa-out/`.

## Verification
- Always run `npm test` (`node --test test/*.test.mjs`) before finishing any change.
