/**
 * Secret Santa Budget Guidelines & Wishlist-Aware Recommendations.
 * Pure zero-dependency ESM — safe for both Node.js CLI and browser (GitHub Pages).
 */

import { BUDGET_PRESETS } from './schema.mjs';

/**
 * Compute median of a sorted numeric array.
 * @param {number[]} sorted
 * @returns {number}
 */
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Round a USD amount up/nearest to a clean $5 increment.
 * @param {number} n
 * @returns {number}
 */
function roundToFive(n) {
  return Math.max(5, Math.round(n / 5) * 5);
}

/**
 * Analyze participant wishlists against the configured budget and generate
 * budget recommendations & per-participant readiness diagnostics.
 *
 * @param {object} config Normalized Secret Santa config
 * @returns {{
 *   currency: string,
 *   configured: { min: number, recommended: number, max: number },
 *   presets: typeof BUDGET_PRESETS,
 *   wishlistStats: {
 *     pricedItemCount: number,
 *     minPrice: number|null,
 *     medianPrice: number|null,
 *     p75Price: number|null,
 *     maxPrice: number|null,
 *   },
 *   suggestedBudget: { min: number, recommended: number, max: number, reason: string } | null,
 *   participantReadiness: Array<{
 *     id: string,
 *     name: string,
 *     hasWishlist: boolean,
 *     totalItems: number,
 *     itemsWithinBudget: number,
 *     status: 'ready' | 'over-budget' | 'link-only' | 'missing',
 *     message: string
 *   }>
 * }}
 */
export function analyzeBudgetAndWishlists(config) {
  const budget = config.budget || { currency: 'USD', min: 35, recommended: 50, max: 60 };
  const allPrices = [];
  const participantReadiness = [];

  for (const p of config.participants || []) {
    const items = Array.isArray(p.wishlistItems) ? p.wishlistItems : [];
    const priced = items.filter((w) => typeof w.price === 'number' && Number.isFinite(w.price));
    for (const w of priced) allPrices.push(w.price);

    const withinBudget = priced.filter((w) => w.price <= budget.max);
    const hasLink = Boolean(p.wishlistUrl || p.wishlistFile);

    let status = 'ready';
    let message = '';

    if (items.length === 0 && !hasLink) {
      status = 'missing';
      message = 'No wishlist items or link attached yet.';
    } else if (items.length === 0 && hasLink) {
      status = 'link-only';
      message = 'External wishlist link/file attached (verify items fit budget).';
    } else if (priced.length > 0 && withinBudget.length === 0) {
      const cheapest = Math.min(...priced.map((w) => w.price));
      status = 'over-budget';
      message = `All ${priced.length} priced item(s) exceed max budget (${budget.currency} ${budget.max}); cheapest is ${budget.currency} ${cheapest.toFixed(2)}.`;
    } else {
      status = 'ready';
      message = `${items.length} item(s) listed (${withinBudget.length} priced within ${budget.currency} ${budget.max}).`;
    }

    participantReadiness.push({
      id: p.id,
      name: p.name,
      hasWishlist: items.length > 0 || hasLink,
      totalItems: items.length,
      itemsWithinBudget: withinBudget.length,
      status,
      message,
    });
  }

  allPrices.sort((a, b) => a - b);

  let wishlistStats = {
    pricedItemCount: 0,
    minPrice: null,
    medianPrice: null,
    p75Price: null,
    maxPrice: null,
  };
  let suggestedBudget = null;

  if (allPrices.length >= 2) {
    const minPrice = allPrices[0];
    const medianPrice = Math.round(percentile(allPrices, 0.5) * 100) / 100;
    const p75Price = Math.round(percentile(allPrices, 0.75) * 100) / 100;
    const maxPrice = allPrices[allPrices.length - 1];

    wishlistStats = {
      pricedItemCount: allPrices.length,
      minPrice,
      medianPrice,
      p75Price,
      maxPrice,
    };

    const sugMin = roundToFive(Math.max(10, medianPrice * 0.7));
    const sugRec = roundToFive(medianPrice);
    const sugMax = Math.max(sugRec + 10, roundToFive(p75Price * 1.1));

    suggestedBudget = {
      min: sugMin,
      recommended: sugRec,
      max: sugMax,
      reason: `Based on ${allPrices.length} priced wishlist items (median ${budget.currency} ${medianPrice.toFixed(2)}, 75th pct ${budget.currency} ${p75Price.toFixed(2)}).`,
    };
  }

  return {
    currency: budget.currency,
    configured: {
      min: budget.min,
      recommended: budget.recommended,
      max: budget.max,
    },
    presets: BUDGET_PRESETS,
    wishlistStats,
    suggestedBudget,
    participantReadiness,
  };
}

/**
 * Pick recommended gift ideas from a recipient's wishlist items that fit within the Secret Santa max budget.
 * Prioritizes Priority 1 > 2 > 3 > Unranked, then closest to the recommended target without exceeding max.
 *
 * @param {Array<object>} wishlistItems
 * @param {object} budget
 * @returns {{ items: Array<object>, total: number, remaining: number }}
 */
export function suggestGiftsForRecipient(wishlistItems = [], budget = { max: 60, recommended: 50 }) {
  const cap = Number(budget?.max ?? 60);
  const priced = (wishlistItems || [])
    .filter((w) => typeof w.price === 'number' && Number.isFinite(w.price) && w.price > 0 && w.price <= cap)
    .sort((a, b) => {
      const pa = typeof a.priority === 'number' ? a.priority : 4;
      const pb = typeof b.priority === 'number' ? b.priority : 4;
      if (pa !== pb) return pa - pb;
      return b.price - a.price;
    });

  const chosen = [];
  let total = 0;

  for (const item of priced) {
    if (total + item.price <= cap + 1e-6) {
      chosen.push(item);
      total = Math.round((total + item.price) * 100) / 100;
    }
  }

  return {
    items: chosen,
    total,
    remaining: Math.round((cap - total) * 100) / 100,
  };
}
