/**
 * Public exports for Santa's Helper rule-aware budget planner (`src/planner/`).
 *
 * Note: Browser clients (e.g. `docs/app.mjs`) should import directly from
 * `./rule-parser.mjs` and `./bundle-solver.mjs`, which are pure zero-dependency ESM.
 */

export {
  parseItemRules,
  validateSelectionRules,
  matchesTarget,
  normalizeRuleKey,
} from './rule-parser.mjs';

export {
  solveTieredBundle,
  generateDefaultAutoBundles,
  tierLabel,
} from './bundle-solver.mjs';

export {
  writeTieredBundleSheet,
  writeOverviewSheet,
  quoteSheetRef,
  sanitizeSheetName,
} from './overview-builder.mjs';
