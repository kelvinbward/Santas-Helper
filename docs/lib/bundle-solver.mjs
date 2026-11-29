/**
 * Rule-aware tiered budget bundle solver for Santa's Helper (`santas-helper`).
 * Pure zero-dependency ESM — self-contained browser mirror of `src/planner/bundle-solver.mjs`.
 */

import {
  DEFAULT_TIERS,
  DEFAULT_PRIORITY_WEIGHTS,
  effectivePrice,
  isItemInStock,
  normalizePriority,
} from './contracts.mjs';
import {
  parseItemRules,
  matchesTarget,
  normalizeRuleKey,
} from './rule-parser.mjs';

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

    if (autoRegex && cap === autoTierCap) {
      const matched = eligible
        .filter(it => !usedIds.has(it.id) && autoRegex.test(`${it.category || ''} ${it.item || ''}`))
        .sort((a, b) => b.effectiveCost - a.effectiveCost);

      for (const it of matched) {
        usedIds.add(it.id);
        rows.push({ ...it, tier: label });
      }
    }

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

function resolvePickOneConflicts(candidates, rulesById, weights) {
  const groups = new Map();
  const assignedGroup = new Map();

  for (const it of candidates) {
    const r = rulesById.get(it.id);
    if (!r?.pickOneGroup) continue;
    const norm = normalizeRuleKey(r.pickOneGroup);
    if (!groups.has(norm)) groups.set(norm, []);
    groups.get(norm).push(it);
    assignedGroup.set(it.id, norm);
  }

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

function collectDependencyPackage(item, pool, rulesById, selectedIds, weights, visiting = new Set()) {
  if (visiting.has(item.id)) return null;
  visiting.add(item.id);

  const rules = rulesById.get(item.id);
  const pkg = [];
  const pkgIds = new Set();

  if (rules && rules.requires.length > 0) {
    for (const reqTarget of rules.requires) {
      const alreadySelected = pool.some(
        p => p.id !== item.id && selectedIds.has(p.id) && matchesTarget(p, reqTarget)
      );
      if (alreadySelected) continue;

      const matchingDeps = pool
        .filter(p => p.id !== item.id && !selectedIds.has(p.id) && matchesTarget(p, reqTarget))
        .sort((a, b) => {
          const pwDiff = getPriorityWeight(b.priority, weights) - getPriorityWeight(a.priority, weights);
          if (pwDiff !== 0) return pwDiff;
          return a.effectiveCost - b.effectiveCost;
        });

      if (matchingDeps.length === 0) {
        return null;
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

function scoreItem(it, rules, selectedSets, bundleConfig, weights) {
  const pw = getPriorityWeight(it.priority, weights);
  let score = pw;

  if (it.estPrice !== null && it.estPrice !== undefined && Number(it.estPrice) > it.effectiveCost) {
    const est = Number(it.estPrice);
    const discountRatio = Math.min(0.8, (est - it.effectiveCost) / est);
    score += discountRatio * (bundleConfig.preferValue ? 2.5 : 1.2);
  }

  if (rules?.sets?.length) {
    const hasSelectedSetMate = rules.sets.some(s => selectedSets.has(normalizeRuleKey(s)));
    if (hasSelectedSetMate) {
      score *= bundleConfig.preferSets ? 2.2 : 1.65;
    } else {
      score *= 1.08;
    }
  }

  if (bundleConfig.preferCategory) {
    const pref = normalizeRuleKey(bundleConfig.preferCategory);
    const cat = normalizeRuleKey(it.category || '');
    const sheet = normalizeRuleKey(it.sheet || '');
    if (cat === pref || sheet === pref) {
      score *= Number(bundleConfig.preferCategoryBoost || 8.0);
    }
  }

  const costExponent = bundleConfig.preferValue ? 0.65 : 0.42;
  return score / Math.pow(Math.max(it.effectiveCost, 5), costExponent);
}

function solveAuto(eligible, bundleConfig, tiers, globalOpts) {
  const weights = {
    ...DEFAULT_PRIORITY_WEIGHTS,
    ...(globalOpts.priorityWeights || {}),
    ...(bundleConfig.priorityWeights || {}),
  };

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

  const rulesById = new Map(candidates.map(it => [it.id, parseItemRules(it)]));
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

        const pkg = collectDependencyPackage(it, pool, rulesById, selectedIds, weights);
        if (!pkg || pkg.length === 0) continue;

        const pkgCost = Number(pkg.reduce((sum, p) => sum + p.effectiveCost, 0).toFixed(2));
        if (pkgCost > remainingBudget) continue;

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
