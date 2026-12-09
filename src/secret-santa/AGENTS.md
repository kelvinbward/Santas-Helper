# `src/secret-santa/` Agent Guide

## Purpose
Core Secret Santa engine supporting constraints, wishlist-aware budget guidelines, Blind vs. Trusted Admin ("Head Elf") anonymity modes, Web Crypto sealing/reveal links, email rendering, SMTP/Resend dispatch, CLI commands, and an optional local-only persistence server.

## Files
- **Browser-safe (mirrored to `docs/lib/secret-santa/`)**:
  - `schema.mjs`: Canonical `SecretSantaEvent` schema, budget presets, normalization, and validation.
  - `matcher.mjs`: CSPRNG + MCV backtracking constraint solver (self, households, custom exclusions, prior-year history, forced pairs, no reciprocal 2-cycles).
  - `budget.mjs`: Wishlist price distribution analyzer, budget suggestions, readiness checks, and budget-fit gift suggestions.
  - `crypto.mjs`: Cross-platform Web Crypto (`AES-256-GCM` + `PBKDF2-SHA256`) for sealed ledgers and `#reveal=` URL tokens.
  - `email-renderer.mjs`: Renders HTML, plain-text, RFC 5322 `.eml`, `mailto:`, and Anonymous Q&A Relay emails.
- **Node-only (CLI & optional local Docker container)**:
  - `mailer.mjs`: Outbound email via `nodemailer` (SMTP) or Resend HTTP API, plus `.eml`/`.html` directory export.
  - `local-server.mjs`: Optional local-only HTTP server serving `docs/` + `/api/secret-santa/*` for local volume persistence and email dispatch.
  - `cli.mjs`: Implements `santas-helper secret-santa init | validate | draw | resend | admin | serve`.
  - `index.mjs`: Barrel exports.

## Privacy Invariants
- In **Blind Mode**, never print receiver names to stdout or include receiver names in exported `.eml`/`.html` filenames.
- `openAdminManifest()` MUST refuse to open ledgers created in Blind Mode.
- Whenever modifying any browser-safe file here, mirror the updated file to `docs/lib/secret-santa/`.

## Testing
- Covered by `test/secret-santa.test.mjs`.
