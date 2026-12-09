# `src/planner/` Agent Guide

## Purpose
Rule-aware tiered budget bundle optimization and Excel `Overview` dashboard generation.

## Files
- `rule-parser.mjs`: Parses `Set:`, `Requires:`, and `Pick 1:` directives from rule columns and inline notes. **Mirrored to `docs/lib/rule-parser.mjs`.**
- `bundle-solver.mjs`: Auto and curated cumulative tiered budget solver enforcing dependencies, mutual exclusions, and set cohesion. **Mirrored to `docs/lib/bundle-solver.mjs`.**
- `overview-builder.mjs`: Writes styled Excel `Budget - $...` tabs and the live-formula `Overview` summary sheet.
- `index.mjs`: Barrel exports.

## Testing
- Covered by `test/planner.test.mjs`, including a penny-exact 5-bundle regression test. Do not break curated totals.
