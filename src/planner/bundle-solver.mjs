/**
 * Rule-aware tiered budget bundle solver for Santa's Helper (`santas-helper`).
 * Pure zero-dependency ESM — safe for both Node.js CLI and browser (GitHub Pages).
 *
 * Supports:
 *   - `mode: "curated"` (exact backward compatibility with bundles.config.json pinned keys + autoIncludeRegex)
 *   - `mode: "auto"` (generic algorithmic solver for any CSV/XLSX with Set/Requires/Pick 1 enforcement)
 */

import {
  DEFAULT_TIERS,
  DEFAULT_PRIORITY_WEIGHTS,
  effectivePrice,
  isItemInStock,
  normalizePriority,
} from '../contracts.mjs';
import {
  parseItemRules,
  matchesTarget,
  normalizeRuleKey,
} from './rule-parser.mjs';

/**
 * Format a tier label consistent with legacy formulas ("Core $500", "Add-On $750", "Add-On $1000").
 * @param {number} cap
 * @param {number} index
 * @returns {string}
 */
export function tierLabel(cap, index) {
  return index === 0 ? `Core $${cap}` : `Add-On $${cap}`;
}

function normalizeTiers(rawTiers) {
  if (!Array.isArray(rawTiers) || rawTiers.length === 0) {
    return [...DEFAULT_TIERS];
  }
  const cleaned = rawTiers
    .map(Number)
    .filter(n => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  return cleaned.length > 0 ? cleaned : [...DEFAULT_TIERS];
}

function normalizeItem(raw, includeShipping) {
  const id = String(raw.id ?? raw.key ?? `${raw.sheet ?? raw.tab ?? 'Sheet'}!R${raw.row ?? 0}`);
  const sheet = String(raw.sheet ?? raw.tab ?? '');
  const notes = String(raw.notes ?? raw.note ?? '');
  const inStock = raw.inStock !== undefined ? Boolean(raw.inStock) : isItemInStock(notes);
  const priority = normalizePriority(raw.priority);
  const effCost = effectivePrice(raw, includeShipping);

  return {
    ...raw,
    id,
    sheet,
    notes,
    inStock,
    priority,
    effectiveCost: effCost,
  };
}

function computeTierTotals(tiers, rows) {
  const labels = tiers.map((cap, idx) => tierLabel(cap, idx));
  let runningTotal = 0;
  let runningCount = 0;

  return tiers.map((cap, idx) => {
    const label = labels[idx];
    const inThisTier = rows.filter(r => r.tier === label);
    const tierSum = inThisTier.reduce((sum, r) => sum + Number(r.effectiveCost || 0), 0);
    runningTotal = Number((runningTotal + tierSum).toFixed(2));
    runningCount += inThisTier.length;
    return {
      cap,
      label,
      total: runningTotal,
      remaining: Number((cap - runningTotal).toFixed(2)),
      count: runningCount,
    };
  });
}

function getPriorityWeight(priority, weights) {
  if (weights && weights[priority] !== undefined) return Number(weights[priority]);
  if (weights && weights[String(priority)] !== undefined) return Number(weights[String(priority)]);
  return Number(weights?.Unranked ?? DEFAULT_PRIORITY_WEIGHTS.Unranked);
}

/**
 * Curated solver: uses `pinned` tier keys and optional `autoIncludeRegex` / `autoIncludeTier`.
 */
function solveCurated(eligible, bundleConfig, tiers) {
  const byId = new Map(eligible.map(it => [it.id, it]));
  const usedIds = new Set();
  const rows = [];

  const autoRegex = bundleConfig.autoIncludeRegex
    ? new RegExp(bundleConfig.autoIncludeRegex, 'i')
    : null;
  const autoTierCap = bundleConfig.autoIncludeTier !== undefined
    ? Number(bundleConfig.autoIncludeTier)
    : tiers[0];

  const pinned = bundleConfig.pinned || {};

  tiers.forEach((cap, idx) => {
    const label = tierLabel(cap, idx);

    // 1. Optional autoIncludeRegex items for this tier (sorted descending by effectiveCost)
    if (autoRegex && cap === autoTierCap) {
      const matched = eligible
        .filter(it => !usedIds.has(it.id) && autoRegex.test(`${it.category || ''} ${it.item || ''}`))
        .sort((a, b) => b.effectiveCost - a.effectiveCost);

      for (const it of matched) {
        usedIds.add(it.id);
        rows.push({ ...it, tier: label });
      }
    }

    // 2. Pinned keys for this tier (supports lookup by numeric cap string "500" or label "Core $500")
    const pinnedKeys = pinned[String(cap)] ?? pinned[label] ?? [];
    for (const key of pinnedKeys) {
      const it = byId.get(key);
      if (!it || usedIds.has(it.id)) continue;
      usedIds.add(it.id);
      rows.push({ ...it, tier: label });
    }
  });

  return rows;
}

/**
 * Resolve Pick 1 / duplicate-of conflict groups by keeping the highest-priority, cheapest representative.
 */
function resolvePickOneConflicts(candidates, rulesById, weights) {
  /** @type {Map<string, any[]>} */
  const groups = new Map();
  const assignedGroup = new Map();

  // First pass: items with explicit pickOneGroup
  for (const it of candidates) {
    const r = rulesById.get(it.id);
    if (!r?.pickOneGroup) continue;
    const norm = normalizeRuleKey(r.pickOneGroup);
    if (!groups.has(norm)) groups.set(norm, []);
    groups.get(norm).push(it);
    assignedGroup.set(it.id, norm);
  }

  // Second pass: catch asymmetric `duplicate of <target>` items whose target has no Pick 1 tag
  for (const [norm, members] of groups.entries()) {
    const rawLabel = rulesById.get(members[0].id).pickOneGroup;
    for (const it of candidates) {
      if (assignedGroup.has(it.id)) continue;
      if (matchesTarget(it, rawLabel)) {
        members.push(it);
        assignedGroup.set(it.id, norm);
      }
    }
  }

  const excludedIds = new Set();
  for (const members of groups.values()) {
    if (members.length <= 1) continue;
    // Sort best first: higher priority weight -> lower effectiveCost -> lower row/stable order
    const sorted = [...members].sort((a, b) => {
      const pwDiff = getPriorityWeight(b.priority, weights) - getPriorityWeight(a.priority, weights);
      if (pwDiff !== 0) return pwDiff;
      const priceDiff = a.effectiveCost - b.effectiveCost;
      if (priceDiff !== 0) return priceDiff;
      return (a.row || 0) - (b.row || 0);
    });
    for (let i = 1; i < sorted.length; i++) {
      excludedIds.add(sorted[i].id);
    }
  }

  return candidates.filter(it => !excludedIds.has(it.id));
}

/**
 * Resolve transitive Requires: dependencies for an item within the available pool.
 * Returns null if any required dependency is missing or cyclic.
 */
function collectDependencyPackage(item, pool, rulesById, selectedIds, weights, visiting = new Set()) {
  if (visiting.has(item.id)) return null; // cycle guard
  visiting.add(item.id);

  const rules = rulesById.get(item.id);
  const pkg = [];
  const pkgIds = new Set();

  if (rules && rules.requires.length > 0) {
    for (const reqTarget of rules.requires) {
      // Already satisfied by an item in selectedIds?
      const alreadySelected = pool.some(
        p => p.id !== item.id && selectedIds.has(p.id) && matchesTarget(p, reqTarget)
      );
      if (alreadySelected) continue;

      // Find best matching unselected dependency in pool
      const matchingDeps = pool
        .filter(p => p.id !== item.id && !selectedIds.has(p.id) && matchesTarget(p, reqTarget))
        .sort((a, b) => {
          const pwDiff = getPriorityWeight(b.priority, weights) - getPriorityWeight(a.priority, weights);
          if (pwDiff !== 0) return pwDiff;
          return a.effectiveCost - b.effectiveCost;
        });

      if (matchingDeps.length === 0) {
        return null; // Unsatisfiable dependency -> cannot pick this item
      }

      const chosenDep = matchingDeps[0];
      const depPkg = collectDependencyPackage(chosenDep, pool, rulesById, selectedIds, weights, new Set(visiting));
      if (!depPkg) return null;

      for (const depItem of depPkg) {
        if (!pkgIds.has(depItem.id) && !selectedIds.has(depItem.id)) {
          pkgIds.add(depItem.id);
          pkg.push(depItem);
        }
      }
    }
  }

  if (!pkgIds.has(item.id) && !selectedIds.has(item.id)) {
    pkgIds.add(item.id);
    pkg.push(item);
  }

  return pkg;
}

/**
 * Score an individual item for the auto solver.
 */
function scoreItem(it, rules, selectedSets, bundleConfig, weights) {
  const pw = getPriorityWeight(it.priority, weights);
  let score = pw;

  // Sale discount bonus if estPrice > effectiveCost
  if (it.estPrice !== null && it.estPrice !== undefined && Number(it.estPrice) > it.effectiveCost) {
    const est = Number(it.estPrice);
    const discountRatio = Math.min(0.8, (est - it.effectiveCost) / est);
    score += discountRatio * (bundleConfig.preferValue ? 2.5 : 1.2);
  }

  // Set cohesion bonus when another member of the same Set: is already selected
  if (rules?.sets?.length) {
    const hasSelectedSetMate = rules.sets.some(s => selectedSets.has(normalizeRuleKey(s)));
    if (hasSelectedSetMate) {
      score *= bundleConfig.preferSets ? 2.2 : 1.65;
    } else {
      // Slight nudge for set items so sets are attractive
      score *= 1.08;
    }
  }

  // Category preference boost (used for "<Top Category> Focus" bundles)
  if (bundleConfig.preferCategory) {
    const pref = normalizeRuleKey(bundleConfig.preferCategory);
    const cat = normalizeRuleKey(it.category || '');
    const sheet = normalizeRuleKey(it.sheet || '');
    if (cat === pref || sheet === pref) {
      score *= Number(bundleConfig.preferCategoryBoost || 8.0);
    }
  }

  // Value-per-dollar normalization (sublinear cost denominator so flagship P1 items still compete)
  const costExponent = bundleConfig.preferValue ? 0.65 : 0.42;
  return score / Math.pow(Math.max(it.effectiveCost, 5), costExponent);
}

/**
 * Algorithmic solver for generic CSV/XLSX wishlists with zero pinned keys.
 */
function solveAuto(eligible, bundleConfig, tiers, globalOpts) {
  const weights = {
    ...DEFAULT_PRIORITY_WEIGHTS,
    ...(globalOpts.priorityWeights || {}),
    ...(bundleConfig.priorityWeights || {}),
  };

  // Apply optional bundle-level filters
  let candidates = eligible;
  if (typeof bundleConfig.filter === 'function') {
    candidates = candidates.filter(bundleConfig.filter);
  }
  if (bundleConfig.categoryFilter) {
    const allowed = (Array.isArray(bundleConfig.categoryFilter)
      ? bundleConfig.categoryFilter
      : [bundleConfig.categoryFilter]
    ).map(normalizeRuleKey);
    candidates = candidates.filter(it => {
      const cat = normalizeRuleKey(it.category || '');
      const sheet = normalizeRuleKey(it.sheet || '');
      return allowed.includes(cat) || allowed.includes(sheet);
    });
  }
  if (Array.isArray(bundleConfig.priorityFilter) && bundleConfig.priorityFilter.length > 0) {
    const allowedPrios = new Set(bundleConfig.priorityFilter.map(normalizePriority));
    candidates = candidates.filter(it => allowedPrios.has(it.priority));
  }

  // Parse rules for all candidates
  const rulesById = new Map(candidates.map(it => [it.id, parseItemRules(it)]));

  // Enforce Pick 1: / duplicate of conflicts
  const pool = resolvePickOneConflicts(candidates, rulesById, weights);

  const selectedIds = new Set();
  const selectedSets = new Set();
  const rows = [];
  let cumulativeSpend = 0;

  tiers.forEach((cap, idx) => {
    const label = tierLabel(cap, idx);

    while (true) {
      const remainingBudget = Number((cap - cumulativeSpend).toFixed(2));
      if (remainingBudget <= 0) break;

      let bestChoice = null;

      for (const it of pool) {
        if (selectedIds.has(it.id)) continue;
        if (it.effectiveCost > remainingBudget) continue;

        // Collect item + any unselected Requires: dependencies as an atomic package
        const pkg = collectDependencyPackage(it, pool, rulesById, selectedIds, weights);
        if (!pkg || pkg.length === 0) continue;

        const pkgCost = Number(pkg.reduce((sum, p) => sum + p.effectiveCost, 0).toFixed(2));
        if (pkgCost > remainingBudget) continue;

        // Compute average package score
        let pkgScoreSum = 0;
        for (const p of pkg) {
          pkgScoreSum += scoreItem(p, rulesById.get(p.id), selectedSets, bundleConfig, weights);
        }
        const pkgScore = pkgScoreSum / pkg.length;

        if (
          !bestChoice ||
          pkgScore > bestChoice.score + 1e-9 ||
          (Math.abs(pkgScore - bestChoice.score) <= 1e-9 && pkgCost > bestChoice.cost)
        ) {
          bestChoice = { pkg, cost: pkgCost, score: pkgScore };
        }
      }

      if (!bestChoice) break;

      for (const chosen of bestChoice.pkg) {
        if (selectedIds.has(chosen.id)) continue;
        selectedIds.add(chosen.id);
        const r = rulesById.get(chosen.id);
        if (r?.sets) {
          for (const s of r.sets) selectedSets.add(normalizeRuleKey(s));
        }
        rows.push({ ...chosen, tier: label });
        cumulativeSpend = Number((cumulativeSpend + chosen.effectiveCost).toFixed(2));
      }
    }
  });

  return rows;
}

/**
 * Solve a single tiered bundle in either `curated` or `auto` mode.
 *
 * @param {Array<import('../contracts.mjs').ItemRecord>} items
 * @param {Object} bundleConfig
 * @param {Object} [globalOpts]
 * @param {number[]} [globalOpts.tiers]
 * @param {boolean} [globalOpts.excludeSoldOut]
 * @param {boolean} [globalOpts.includeShipping]
 * @param {Record<string|number, number>} [globalOpts.priorityWeights]
 * @returns {{
 *   name: string,
 *   subtitle: string,
 *   tiers: number[],
 *   rows: Array<import('../contracts.mjs').ItemRecord & { tier: string, effectiveCost: number }>,
 *   tierTotals: Array<{ cap: number, label: string, total: number, remaining: number, count: number }>
 * }}
 */
export function solveTieredBundle(items, bundleConfig = {}, globalOpts = {}) {
  const tiers = normalizeTiers(bundleConfig.tiers ?? globalOpts.tiers);
  const excludeSoldOut = globalOpts.excludeSoldOut !== undefined ? Boolean(globalOpts.excludeSoldOut) : true;
  const includeShipping = globalOpts.includeShipping !== undefined ? Boolean(globalOpts.includeShipping) : false;

  const eligible = (Array.isArray(items) ? items : [])
    .map(raw => normalizeItem(raw, includeShipping))
    .filter(it => {
      if (!it.item) return false;
      if (it.effectiveCost === null || it.effectiveCost < 0) return false;
      if (excludeSoldOut && !it.inStock) return false;
      return true;
    });

  const mode = bundleConfig.mode || (bundleConfig.pinned ? 'curated' : 'auto');
  const rows = mode === 'curated'
    ? solveCurated(eligible, bundleConfig, tiers)
    : solveAuto(eligible, bundleConfig, tiers, globalOpts);

  const tierTotals = computeTierTotals(tiers, rows);
  const tiersStr = tiers.map(t => `$${t.toLocaleString('en-US')}`).join(' / ');

  return {
    name: bundleConfig.name || 'Tiered Bundle',
    subtitle: bundleConfig.subtitle || `Tiered ${tiersStr}`,
    tiers,
    rows,
    tierTotals,
  };
}

/**
 * Automatically generate 2–3 smart bundles for any generic spreadsheet:
 *   1. "Best Value Mix"
 *   2. "Priority 1 Focus"
 *   3. "<Top Category> Focus" (if the largest category/sheet has >= 4 eligible items)
 *
 * @param {Array<import('../contracts.mjs').ItemRecord>} items
 * @param {number[]} [tiers]
 * @param {Object} [opts]
 */
export function generateDefaultAutoBundles(items, tiers = DEFAULT_TIERS, opts = {}) {
  const normalizedTiers = normalizeTiers(tiers);
  const tiersStr = normalizedTiers.map(t => `$${t.toLocaleString('en-US')}`).join(' / ');
  const includeShipping = Boolean(opts.includeShipping);
  const excludeSoldOut = opts.excludeSoldOut !== undefined ? Boolean(opts.excludeSoldOut) : true;

  const eligible = (Array.isArray(items) ? items : [])
    .map(raw => normalizeItem(raw, includeShipping))
    .filter(it => it.item && it.effectiveCost !== null && it.effectiveCost >= 0 && (!excludeSoldOut || it.inStock));

  const configs = [
    {
      name: 'Best Value Mix',
      subtitle: `Balanced Priority + Sale Discounts + Set Cohesion — Tiered ${tiersStr}`,
      mode: 'auto',
      preferValue: true,
      preferSets: true,
    },
    {
      name: 'Priority 1 Focus',
      subtitle: `Highest-Priority Must-Haves First — Tiered ${tiersStr}`,
      mode: 'auto',
      priorityWeights: { 1: 12.0, 2: 2.0, 3: 0.5, Unranked: 0.25 },
      preferValue: false,
      preferSets: true,
    },
  ];

  // Find top category (prefer item.category, fall back to item.sheet)
  const counts = new Map();
  for (const it of eligible) {
    const label = String(it.category || it.sheet || '').trim();
    if (!label) continue;
    counts.set(label, (counts.get(label) || 0) + 1);
  }

  let topCategory = null;
  let topCount = 0;
  for (const [cat, count] of counts.entries()) {
    if (count > topCount) {
      topCategory = cat;
      topCount = count;
    }
  }

  if (topCategory && topCount >= 4) {
    // Keep tab name <= 31 chars for Excel compatibility
    const maxCatLen = 31 - ' Focus'.length;
    const shortCat = topCategory.length > maxCatLen ? topCategory.slice(0, maxCatLen).trim() : topCategory;
    configs.push({
      name: `${shortCat} Focus`,
      subtitle: `${topCategory} Favorites First + Complementary Picks — Tiered ${tiersStr}`,
      mode: 'auto',
      preferCategory: topCategory,
      preferCategoryBoost: 10.0,
      preferSets: true,
    });
  }

  return configs.map(cfg =>
    solveTieredBundle(items, cfg, { ...opts, tiers: normalizedTiers })
  );
}
