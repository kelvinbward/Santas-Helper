# `docs/` Agent Guide (GitHub Pages Static Web App)

## Purpose
Zero-build, static browser application published directly via GitHub Pages (`/docs`).

## Architectural Rule: Zero Persistence on GitHub Pages
- GitHub Pages serves only static assets (`index.html`, `secret-santa.html`, `help.html`, `styles.css`, `app.mjs`, `secret-santa.mjs`, and `lib/`).
- **Never require a backend or database for GitHub Pages.** All parsing, budget solving, Secret Santa matching, and `#reveal=` decryption run 100% client-side.
- `secret-santa.mjs` probes `/api/secret-santa/health` on load; if present (i.e., running inside the optional local Docker container), it progressively enhances the UI with local save/load and live email dispatch. On GitHub Pages, the probe gracefully fails and the UI remains 100% static and ephemeral.

## Files
- `index.html` & `app.mjs`: Interactive Wishlist Budget Planner.
- `secret-santa.html` & `secret-santa.mjs`: Secret Santa Organizer, Head Elf Relay, and `#reveal=` Participant View.
- `help.html`: Schema reference and rule syntax guide.
- `styles.css`: Shared Slate & Teal responsive design system.
- `lib/`: Browser-safe ESM mirrors of `src/` modules (keep in sync with `src/`).
