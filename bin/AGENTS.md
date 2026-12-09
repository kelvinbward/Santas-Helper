# `bin/` Agent Guide

## Purpose
Contains the executable CLI entrypoint for `santas-helper`.

## Files
- `santas-helper.mjs`: Parses CLI flags and dispatches top-level commands (`init`, `scrape`, `plan`, `report`, `export-gsheets`, `secret-santa`).

## Conventions
- Keep `bin/santas-helper.mjs` focused on argument parsing, help text, and high-level orchestration; place domain logic in `src/`.
- Support `--help` / `-h` on every command and subcommand.
- Exit with non-zero status (`process.exit(1)`) on invalid input or failed validation, printing actionable messages to `stderr`.
