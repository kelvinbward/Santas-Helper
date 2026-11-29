import { effectivePrice, isItemInStock, normalizeDomain, normalizePriority } from '../contracts.mjs';

const CAUTION_NOTE_REGEX = /manual|check|error|failed|blocked|captcha|timeout|403|429|verify|approx|estimate|caution|unavailable|no price/i;

function fmtMoney(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  const n = Number(val);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtSignedMoney(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  const n = Number(val);
  if (Math.abs(n) < 0.005) return '$0.00';
  const sign = n > 0 ? '+' : '-';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function escapeCell(text) {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function formatItemLabel(item) {
  const name = escapeCell(item.item || item.id || 'Unnamed Item');
  const link = typeof item.link === 'string' ? item.link.trim() : '';
  if (link) {
    return `[${name}](${link})`;
  }
  return name;
}

function getCategoryKey(item, singleSheet) {
  if (singleSheet) {
    return item.category || item.sheet || 'Uncategorized';
  }
  return item.sheet || item.category || 'Uncategorized';
}

function normalizeSolvedBundles(solvedBundles) {
  if (!solvedBundles) return [];
  const rows = [];

  const list = Array.isArray(solvedBundles)
    ? solvedBundles
    : Object.entries(solvedBundles).map(([name, val]) => ({ name, ...(val || {}) }));

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const bundleName = entry.name || entry.title || entry.label || entry.id || 'Bundle';

    // Nested tiers array: { name, tiers: [...] } or { name, results: [...] }
    const tiers = Array.isArray(entry.tiers)
      ? entry.tiers
      : Array.isArray(entry.results)
        ? entry.results
        : null;

    if (tiers) {
      for (const t of tiers) {
        if (!t || typeof t !== 'object') continue;
        const picked = Array.isArray(t.items) ? t.items : Array.isArray(t.selected) ? t.selected : [];
        const budget = Number(t.budget ?? t.tier ?? t.cap ?? 0);
        const spent = Number(t.spent ?? t.total ?? t.cost ?? 0);
        const remaining = Number(t.remaining ?? (budget - spent));
        const p1Count =
          typeof t.p1Count === 'number'
            ? t.p1Count
            : picked.filter(it => normalizePriority(it.priority) === 1).length;
        rows.push({
          bundle: bundleName,
          budget,
          itemCount: typeof t.itemCount === 'number' ? t.itemCount : picked.length,
          p1Count,
          spent,
          remaining,
          score: typeof t.score === 'number' ? t.score : null,
        });
      }
      continue;
    }

    // Flat tier entry: { name, budget, spent, remaining, items, score }
    const picked = Array.isArray(entry.items) ? entry.items : Array.isArray(entry.selected) ? entry.selected : [];
    const budget = Number(entry.budget ?? entry.tier ?? entry.cap ?? 0);
    const spent = Number(entry.spent ?? entry.total ?? entry.cost ?? 0);
    const remaining = Number(entry.remaining ?? (budget - spent));
    const p1Count =
      typeof entry.p1Count === 'number'
        ? entry.p1Count
        : picked.filter(it => normalizePriority(it.priority) === 1).length;

    rows.push({
      bundle: bundleName,
      budget,
      itemCount: typeof entry.itemCount === 'number' ? entry.itemCount : picked.length,
      p1Count,
      spent,
      remaining,
      score: typeof entry.score === 'number' ? entry.score : null,
    });
  }

  return rows;
}

/**
 * Generate a GitHub-flavored Markdown report for wishlist pricing, diffs, bundles, and caution items.
 *
 * @param {object} options
 * @param {Array<import('../contracts.mjs').ItemRecord>} [options.items=[]]
 * @param {Array<object>|Record<string, object>} [options.solvedBundles=[]]
 * @param {object|null} [options.diffs=null]
 * @param {object|null} [options.stats=null]
 * @param {boolean} [options.includeShipping=false]
 * @returns {string}
 */
export function generateMarkdownReport({
  items = [],
  solvedBundles = [],
  diffs = null,
  stats = null,
  includeShipping = false,
} = {}) {
  const lines = [];
  const generatedAt = stats?.generatedAt || new Date().toISOString();

  lines.push("# Santa's Helper — Wishlist & Budget Report");
  lines.push('');
  lines.push(`> Generated: \`${generatedAt}\` | Shipping mode: **${includeShipping ? 'Included' : 'Excluded'}**`);
  lines.push('');

  // 1. Scrape & Coverage Summary
  let total = items.length;
  let priced = 0;
  let inStockCount = 0;
  let soldOutCount = 0;
  let inStockPriced = 0;
  let missingPriceInStock = 0;
  let liveTotalInStock = 0;
  let liveTotalAll = 0;
  let estMaxTotal = 0;
  let estMaxInStock = 0;

  const uniqueSheets = new Set(items.map(it => it.sheet).filter(Boolean));
  const singleSheet = uniqueSheets.size <= 1;

  const categoryMap = new Map();
  const cautionItems = [];

  for (const item of items) {
    const inStock = typeof item.inStock === 'boolean' ? item.inStock : isItemInStock(item.notes);
    const price = effectivePrice(item, includeShipping);
    const est = item.estPrice !== null && item.estPrice !== undefined && Number.isFinite(Number(item.estPrice))
      ? Number(item.estPrice)
      : null;

    if (inStock) inStockCount++;
    else soldOutCount++;

    if (price !== null) {
      priced++;
      liveTotalAll += price;
      if (inStock) {
        inStockPriced++;
        liveTotalInStock += price;
      }
    } else if (inStock) {
      missingPriceInStock++;
    }

    if (est !== null) {
      estMaxTotal += est;
      if (inStock) estMaxInStock += est;
    }

    const catKey = getCategoryKey(item, singleSheet);
    if (!categoryMap.has(catKey)) {
      categoryMap.set(catKey, {
        name: catKey,
        total: 0,
        priced: 0,
        inStock: 0,
        soldOut: 0,
        liveTotal: 0,
        estTotal: 0,
      });
    }
    const cat = categoryMap.get(catKey);
    cat.total++;
    if (inStock) cat.inStock++;
    else cat.soldOut++;
    if (price !== null) {
      cat.priced++;
      if (inStock) cat.liveTotal += price;
    }
    if (est !== null && inStock) {
      cat.estTotal += est;
    }

    const noteStr = String(item.notes || '').trim();
    const needsManualCheck =
      (inStock && price === null) ||
      (inStock && CAUTION_NOTE_REGEX.test(noteStr));

    if (needsManualCheck) {
      cautionItems.push({
        item,
        reason: price === null
          ? (noteStr || 'Missing live price')
          : noteStr,
      });
    }
  }

  const coveragePct = total > 0 ? ((priced / total) * 100).toFixed(1) : '0.0';
  const liveVsEstDelta = liveTotalInStock - estMaxInStock;

  lines.push('## Summary & Coverage');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| :--- | ---: |');
  lines.push(`| Total Items | ${total} |`);
  lines.push(`| Priced Items | ${priced} (${coveragePct}%) |`);
  lines.push(`| In Stock | ${inStockCount} (${inStockPriced} priced, ${missingPriceInStock} unpriced) |`);
  lines.push(`| Sold Out / Ended | ${soldOutCount} |`);
  lines.push(`| Live Total (In-Stock${includeShipping ? ', +Ship' : ''}) | ${fmtMoney(liveTotalInStock)} |`);
  if (Math.abs(liveTotalAll - liveTotalInStock) >= 0.01) {
    lines.push(`| Live Total (All Priced) | ${fmtMoney(liveTotalAll)} |`);
  }
  lines.push(`| Est. Max Total (In-Stock) | ${fmtMoney(estMaxInStock)} |`);
  if (estMaxInStock > 0) {
    lines.push(`| Live vs. Est. Max (In-Stock) | ${fmtSignedMoney(liveVsEstDelta)} |`);
  }
  if (stats && typeof stats === 'object') {
    const statParts = [];
    if (typeof stats.scraped === 'number') statParts.push(`${stats.scraped} scraped`);
    if (typeof stats.cached === 'number') statParts.push(`${stats.cached} cached`);
    if (typeof stats.failed === 'number') statParts.push(`${stats.failed} failed`);
    if (typeof stats.skipped === 'number') statParts.push(`${stats.skipped} skipped`);
    if (typeof stats.durationMs === 'number') statParts.push(`${(stats.durationMs / 1000).toFixed(1)}s`);
    if (statParts.length > 0) {
      lines.push(`| Scrape Run Stats | ${escapeCell(statParts.join(', '))} |`);
    }
  }
  lines.push('');

  // 2. Category Breakdown Table
  if (categoryMap.size > 0) {
    lines.push('## Category Breakdown');
    lines.push('');
    lines.push('| Category | Items | Priced | In Stock | Sold Out | Live Total (In-Stock) | Est. Max (In-Stock) | Delta |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

    for (const cat of categoryMap.values()) {
      const delta = cat.estTotal > 0 ? fmtSignedMoney(cat.liveTotal - cat.estTotal) : '—';
      lines.push(
        `| ${escapeCell(cat.name)} | ${cat.total} | ${cat.priced} | ${cat.inStock} | ${cat.soldOut} | ${fmtMoney(cat.liveTotal)} | ${cat.estTotal > 0 ? fmtMoney(cat.estTotal) : '—'} | ${delta} |`
      );
    }

    const totalDelta = estMaxInStock > 0 ? fmtSignedMoney(liveTotalInStock - estMaxInStock) : '—';
    lines.push(
      `| **Total** | **${total}** | **${priced}** | **${inStockCount}** | **${soldOutCount}** | **${fmtMoney(liveTotalInStock)}** | **${estMaxInStock > 0 ? fmtMoney(estMaxInStock) : '—'}** | **${totalDelta}** |`
    );
    lines.push('');
  }

  // 3. Price Drops & Restock Alerts
  const drops = diffs?.drops || [];
  const allTimeLows = diffs?.allTimeLows || [];
  const restocks = diffs?.restocks || [];
  const newlySoldOut = diffs?.newlySoldOut || [];
  const increases = diffs?.increases || [];
  const hasDiffs =
    drops.length > 0 ||
    allTimeLows.length > 0 ||
    restocks.length > 0 ||
    newlySoldOut.length > 0 ||
    increases.length > 0;

  if (hasDiffs) {
    const atlKeys = new Set(allTimeLows.map(a => a.key));
    lines.push('## Price Drops & Restock Alerts');
    lines.push('');

    if (drops.length > 0) {
      lines.push('### Price Drops');
      lines.push('');
      lines.push('| Item | Retailer | Previous | Current | Change |');
      lines.push('| :--- | :--- | ---: | ---: | ---: |');
      for (const d of drops) {
        const badge = atlKeys.has(d.key) ? ' *(All-Time Low)*' : '';
        lines.push(
          `| ${formatItemLabel(d)}${badge} | ${escapeCell(d.domain || '—')} | ${fmtMoney(d.previousPrice)} | ${fmtMoney(d.currentPrice)} | ${fmtSignedMoney(d.delta)} (${d.deltaPct}%) |`
        );
      }
      lines.push('');
    }

    const extraAtls = allTimeLows.filter(a => !drops.some(d => d.key === a.key));
    if (extraAtls.length > 0) {
      lines.push('### New All-Time Lows');
      lines.push('');
      lines.push('| Item | Retailer | Prev Min | Current | Below Min |');
      lines.push('| :--- | :--- | ---: | ---: | ---: |');
      for (const a of extraAtls) {
        lines.push(
          `| ${formatItemLabel(a)} | ${escapeCell(a.domain || '—')} | ${fmtMoney(a.previousMinPrice)} | ${fmtMoney(a.currentPrice)} | ${fmtSignedMoney(a.delta)} (${a.deltaPct}%) |`
        );
      }
      lines.push('');
    }

    if (restocks.length > 0) {
      lines.push('### Back in Stock');
      lines.push('');
      for (const r of restocks) {
        const priceStr = r.currentPrice !== null ? ` — ${fmtMoney(r.currentPrice)}` : '';
        lines.push(`- ${formatItemLabel(r)} (${escapeCell(r.domain || r.category || 'retailer')})${priceStr}`);
      }
      lines.push('');
    }

    if (newlySoldOut.length > 0) {
      lines.push('### Newly Sold Out');
      lines.push('');
      for (const s of newlySoldOut) {
        lines.push(`- ${formatItemLabel(s)} (${escapeCell(s.domain || s.category || 'retailer')})${s.notes ? ` — ${escapeCell(s.notes)}` : ''}`);
      }
      lines.push('');
    }

    if (increases.length > 0) {
      lines.push('### Price Increases');
      lines.push('');
      lines.push('| Item | Retailer | Previous | Current | Change |');
      lines.push('| :--- | :--- | ---: | ---: | ---: |');
      for (const inc of increases) {
        lines.push(
          `| ${formatItemLabel(inc)} | ${escapeCell(inc.domain || '—')} | ${fmtMoney(inc.previousPrice)} | ${fmtMoney(inc.currentPrice)} | ${fmtSignedMoney(inc.delta)} (+${inc.deltaPct}%) |`
        );
      }
      lines.push('');
    }
  }

  // 4. Tiered Bundle Comparison Table
  const bundleRows = normalizeSolvedBundles(solvedBundles);
  if (bundleRows.length > 0) {
    const hasScores = bundleRows.some(r => r.score !== null);
    lines.push('## Tiered Bundle Comparison');
    lines.push('');
    if (hasScores) {
      lines.push('| Bundle | Tier | Items | P1 Picks | Spent | Remaining | Utilization | Score |');
      lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    } else {
      lines.push('| Bundle | Tier | Items | P1 Picks | Spent | Remaining | Utilization |');
      lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    }

    for (const r of bundleRows) {
      const util = r.budget > 0 ? `${((r.spent / r.budget) * 100).toFixed(1)}%` : '—';
      const baseCols = `| ${escapeCell(r.bundle)} | ${fmtMoney(r.budget)} | ${r.itemCount} | ${r.p1Count} | ${fmtMoney(r.spent)} | ${fmtMoney(r.remaining)} | ${util}`;
      if (hasScores) {
        const scoreStr = r.score !== null ? Number(r.score).toFixed(1) : '—';
        lines.push(`${baseCols} | ${scoreStr} |`);
      } else {
        lines.push(`${baseCols} |`);
      }
    }
    lines.push('');
  }

  // 5. Manual Check / Caution Retailers
  if (cautionItems.length > 0) {
    lines.push('## Manual Check / Caution Retailers');
    lines.push('');
    lines.push('| Retailer | Item | Sheet / Category | Reason / Notes |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const { item, reason } of cautionItems) {
      const domain = item.domain || normalizeDomain(item.link) || '—';
      const loc = [item.sheet, item.category].filter(Boolean).join(' / ') || '—';
      lines.push(`| ${escapeCell(domain)} | ${formatItemLabel(item)} | ${escapeCell(loc)} | ${escapeCell(reason)} |`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}
