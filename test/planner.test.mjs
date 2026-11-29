import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSpreadsheet } from '../src/io/index.mjs';
import { parseItemRules, solveTieredBundle, validateSelectionRules } from '../src/planner/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SAMPLE_CSV = path.join(__dirname, 'fixtures', 'sample.csv');

describe('planner: parseItemRules', () => {
  it('parses explicit Set:, Requires:, and Pick 1: directives', () => {
    const setRules = parseItemRules({ groupRule: 'Set: Cozy' });
    assert.deepEqual(setRules.sets, ['Cozy']);
    assert.deepEqual(setRules.requires, []);
    assert.equal(setRules.pickOneGroup, null);

    const reqRules = parseItemRules({ groupRule: 'Requires: Sample Blaster' });
    assert.deepEqual(reqRules.requires, ['Sample Blaster']);

    const pickRules = parseItemRules({ groupRule: 'Pick 1: Collector Figure' });
    assert.equal(pickRules.pickOneGroup, 'Collector Figure');
  });

  it('parses inline notes ("Priority 0 without ..." and "duplicate of ...")', () => {
    const prioZero = parseItemRules({
      notes: 'In Stock; Priority 0 without Belt Gun',
    });
    assert.deepEqual(prioZero.requires, ['Belt Gun']);

    const dup = parseItemRules({
      notes: 'In Stock; duplicate of ROTF Hightower',
    });
    assert.equal(dup.pickOneGroup, 'ROTF Hightower');

    const inlineSet = parseItemRules({
      notes: 'Part of Florist Set; In Stock',
    });
    assert.deepEqual(inlineSet.sets, ['Florist']);
  });
});

describe('planner: solveTieredBundle (mode: "auto" on sample.csv)', () => {
  it('excludes Sold Out items, enforces Pick 1: and Requires:, and respects --include-shipping', async () => {
    const { items } = await loadSpreadsheet(SAMPLE_CSV);

    // 1. Generous tiers so all eligible non-conflicting items fit
    const resNoShip = solveTieredBundle(
      items,
      { name: 'Auto Test', mode: 'auto' },
      { tiers: [100, 200, 300], excludeSoldOut: true, includeShipping: false }
    );

    const namesNoShip = resNoShip.rows.map(r => r.item);

    // Sold Out Jacket must be excluded
    assert.ok(!namesNoShip.includes('Sold Out Jacket'), 'Sold Out Jacket must be excluded');

    // Pick 1: Collector Figure must select at most 1 figure (and prefers cheaper B at $22.97 when shipping excluded)
    const figsNoShip = resNoShip.rows.filter(r => r.item.startsWith('Collector Figure'));
    assert.equal(figsNoShip.length, 1, 'Pick 1 must choose exactly one Collector Figure');
    assert.equal(figsNoShip[0].item, 'Collector Figure B');

    // Selection must have zero rule violations
    const validation = validateSelectionRules(resNoShip.rows, items);
    assert.equal(validation.valid, true, `Unexpected rule violations: ${JSON.stringify(validation.violations)}`);

    // 2. Requires: Extra Ammo Belt ($17.99) must NEVER be picked if Sample Blaster ($44.97) cannot fit or is missing
    const withoutBlaster = items.filter(it => it.item !== 'Sample Blaster');
    const resNoBlaster = solveTieredBundle(
      withoutBlaster,
      { name: 'No Blaster', mode: 'auto' },
      { tiers: [200], excludeSoldOut: true, includeShipping: false }
    );
    assert.ok(
      !resNoBlaster.rows.some(r => r.item === 'Extra Ammo Belt'),
      'Extra Ammo Belt must not be picked without Sample Blaster'
    );

    // Tight budget ($25): Extra Ammo Belt ($17.99) alone fits, but its dependency Sample Blaster ($44.97) does not
    const resTight = solveTieredBundle(
      items,
      { name: 'Tight Budget', mode: 'auto' },
      { tiers: [25], excludeSoldOut: true, includeShipping: false }
    );
    assert.ok(
      !resTight.rows.some(r => r.item === 'Extra Ammo Belt'),
      'Extra Ammo Belt must not be picked when Sample Blaster exceeds remaining budget'
    );

    // 3. --include-shipping: Collector Figure B has +$5.00 shipping ($22.97 -> $27.97)
    // On full sample.csv, shipping flips Pick 1 from Figure B ($27.97) to Figure A ($24.97, Free shipping) -> +$2.00 total
    const resWithShip = solveTieredBundle(
      items,
      { name: 'Auto Test Ship', mode: 'auto' },
      { tiers: [100, 200, 300], excludeSoldOut: true, includeShipping: true }
    );
    const figsWithShip = resWithShip.rows.filter(r => r.item.startsWith('Collector Figure'));
    assert.equal(figsWithShip.length, 1);
    assert.equal(figsWithShip[0].item, 'Collector Figure A');
    assert.equal(
      Number((resWithShip.tierTotals[2].total - resNoShip.tierTotals[2].total).toFixed(2)),
      2.0
    );

    // Direct shipping check on Collector Figure B alone: $22.97 vs $27.97 (+$5.00)
    const figBOnly = items.filter(it => it.item === 'Collector Figure B');
    const figBNoShip = solveTieredBundle(figBOnly, { mode: 'auto' }, { tiers: [100], includeShipping: false });
    const figBWithShip = solveTieredBundle(figBOnly, { mode: 'auto' }, { tiers: [100], includeShipping: true });
    assert.equal(figBNoShip.tierTotals[0].total, 22.97);
    assert.equal(figBWithShip.tierTotals[0].total, 27.97);
  });
});

describe('planner: curated 5-bundle regression test', () => {
  const xlsxPath = path.join(ROOT_DIR, 'Wishlist_Updated_Live_Prices.xlsx');
  const configPath = path.join(ROOT_DIR, 'bundles.config.json');
  const hasLocalData = fs.existsSync(xlsxPath) && fs.existsSync(configPath);

  it(
    'matches exact penny totals for all 5 curated bundles',
    { skip: !hasLocalData ? 'Wishlist_Updated_Live_Prices.xlsx or bundles.config.json not present' : false },
    async () => {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const bundleNames = config.bundles.map(b => b.name);
      const { items } = await loadSpreadsheet(xlsxPath, { bundleNames });

      const expectedTotals = [
        [499.49, 749.47, 996.39],
        [495.98, 742.95, 991.86],
        [493.19, 746.09, 994.03],
        [494.93, 748.06, 998.52],
        [495.08, 746.05, 990.55],
      ];

      assert.equal(config.bundles.length, expectedTotals.length);

      for (let i = 0; i < config.bundles.length; i++) {
        const bundleCfg = config.bundles[i];
        const solved = solveTieredBundle(items, bundleCfg, {
          tiers: config.tiers,
          excludeSoldOut: config.excludeSoldOut,
          includeShipping: config.includeShipping,
        });
        const actualTotals = solved.tierTotals.map(t => t.total);
        assert.deepEqual(
          actualTotals,
          expectedTotals[i],
          `Mismatch for bundle "${bundleCfg.name}": got ${actualTotals.join('/')}, expected ${expectedTotals[i].join('/')}`
        );
      }
    }
  );
});
