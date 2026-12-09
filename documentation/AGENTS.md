# `documentation/` Agent Guide

## Purpose
Contains human-readable architectural documentation and Mermaid diagrams explaining Santa's Helper's system boundaries, data flows, cryptography, and algorithms.

## Files
- `ARCHITECTURE.md`: High-level system architecture, GitHub Pages vs. Local/Docker boundaries, and module dependency map.
- `SECRET_SANTA.md`: Secret Santa matching engine, Blind vs. Trusted Admin ("Head Elf") anonymity flows, anonymous Q&A relay sequences, and Web Crypto `#reveal=` / ledger architecture.
- `WISHLIST_PIPELINE.md`: Multi-format spreadsheet I/O, two-tier price/stock scraper, rule-aware tiered budget solver, and reporting/Google Sheets pipeline.

## Conventions
- Keep Mermaid diagrams compatible with GitHub's native Mermaid renderer (`flowchart TD/LR`, `sequenceDiagram`, `stateDiagram-v2`).
- Quote node labels that contain parentheses, brackets, or special characters (e.g., `A["Label (Info)"]`).
- Use `<br/>` (not literal `\n`) for line breaks inside Mermaid labels so diagrams render cleanly across GitHub and editor preview extensions.
- Whenever a core module, CLI command, or persistence boundary changes, update the matching diagram here.
