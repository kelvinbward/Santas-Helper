/**
 * Santa's Helper — Interactive Wishlist Budget Planner (Browser ESM)
 * Zero-build static app for GitHub Pages (/docs).
 */

import {
  DEFAULT_TIERS,
  effectivePrice,
  isItemInStock,
  normalizePriority,
} from './lib/contracts.mjs';
import { isSummarySheet } from './lib/column-mapper.mjs';
import {
  parseDelimitedText,
  serializeDelimitedText,
} from './lib/csv-adapter.mjs';
import { parseItemRules } from './lib/rule-parser.mjs';
import { generateDefaultAutoBundles } from './lib/bundle-solver.mjs';

const SHEETJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

/** Built-in sample wishlist showcasing Set:, Requires:, Pick 1:, shipping, sale discounts, and Sold Out handling. */
const SAMPLE_CSV = `Category,Item,Priority,Est. Max Price,Live Price,Link,Notes,Group / Rule
Tech & Audio,Sony WH-1000XM5 Wireless Headphones,1,399.99,298.00,https://www.amazon.com/dp/B09XS7JWHH,"Holiday sale (25% off)",Pick 1: ANC Headphones
Tech & Audio,Bose QuietComfort Ultra Headphones,1,429.00,349.00,https://www.bose.com/p/headphones/bose-quietcomfort-ultra-headphones,"In stock",Pick 1: ANC Headphones
Tech & Audio,Keychron Q1 Max Mechanical Keyboard,1,219.00,189.00,https://www.keychron.com/products/keychron-q1-max-qmk-via-wireless-custom-mechanical-keyboard,"+$12 ship | In stock",Set: Desk Setup
Tech & Audio,Keychron Walnut Palm Rest,2,35.00,29.00,https://www.keychron.com/products/keychron-wooden-palm-rest,"Matches Q1 Max",Set: Desk Setup; Requires: Keychron Q1 Max
Tech & Audio,Logitech MX Master 3S Mouse,2,99.99,89.99,https://www.logitech.com/en-us/products/mice/mx-master-3s.html,"In stock",Set: Desk Setup
Tech & Audio,Anker 737 Power Bank (24000mAh),2,149.99,109.99,https://www.anker.com/products/a1289,"Flash deal",
Coffee & Kitchen,Fellow Ode Gen 2 Coffee Grinder,1,345.00,276.00,https://fellowproducts.com/products/ode-brew-grinder-gen-2,"20% off holiday promo",Set: Espresso Bar
Coffee & Kitchen,Fellow Stagg EKG Electric Kettle,1,195.00,165.00,https://fellowproducts.com/products/stagg-ekg-electric-pour-over-kettle,"In stock",Set: Espresso Bar
Coffee & Kitchen,Fellow Atmos Vacuum Canister,2,40.00,32.00,https://fellowproducts.com/products/atmos-vacuum-canister,"Keeps beans fresh",Set: Espresso Bar; Requires: Fellow Ode Gen 2
Coffee & Kitchen,Ember Mug 2 (14 oz),3,149.95,129.95,https://ember.com/products/ember-mug-2,"+$8 ship",
Apparel & Gear,Patagonia Better Sweater 1/4-Zip,1,139.00,119.00,https://www.patagonia.com/product/mens-better-sweater-quarter-zip-fleece/25523.html,"Navy Blue (M)",
Apparel & Gear,Darn Tough Merino Crew Socks (2-Pack),2,52.00,48.00,https://darntough.com/products/mens-merino-wool-hiker-micro-crew-cushioned-socks,"Lifetime guarantee",
Apparel & Gear,Peak Design Everyday Backpack 20L,2,279.95,249.95,https://www.peakdesign.com/products/everyday-backpack,"Sold Out — Charcoal",
Books & Games,Wingspan Board Game,2,65.00,49.99,https://stonemaiergames.com/games/wingspan/,"In stock",
Books & Games,Wingspan Oceania Expansion,3,35.00,27.50,https://stonemaiergames.com/games/wingspan/wingspan-oceania-expansion/,"Adds nectar dice",Requires: Wingspan Board Game
Books & Games,The Pragmatic Programmer (20th Anniv.),3,49.99,38.50,https://pragprog.com/titles/tpp20/the-pragmatic-programmer-20th-anniversary-edition/,"Hardcover",
`;

const STARTER_TEMPLATE_CSV = `Category,Item,Priority,Est. Max Price,Live Price,Link,Notes,Group / Rule
Tech,Example Wireless Headphones,1,299.99,249.99,https://example.com/headphones,"In stock",Pick 1: Headphones
Tech,Example Alternate Headphones,1,329.99,279.99,https://example.com/headphones-alt,"In stock",Pick 1: Headphones
Kitchen,Example Coffee Grinder,1,200.00,169.00,https://example.com/grinder,"+$10 ship",Set: Coffee Corner
Kitchen,Example Grinder Burr Upgrade,2,65.00,55.00,https://example.com/burrs,"Accessory",Set: Coffee Corner; Requires: Example Coffee Grinder
Apparel,Example Winter Jacket,2,180.00,145.00,https://example.com/jacket,"Sold Out",
`;

/** Application state */
const state = {
  sourceLabel: '',
  items: [],
  tiers: [...DEFAULT_TIERS],
  includeShipping: false,
  excludeSoldOut: true,
  bundles: [],
  activeBundleIdx: 0,
};

let sheetJsPromise = null;

/** DOM references */
const el = {
  btnLoadSample: document.getElementById('btn-load-sample'),
  btnDownloadTemplate: document.getElementById('btn-download-template'),
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('file-input'),
  gsheetsUrl: document.getElementById('gsheets-url'),
  btnLoadGsheets: document.getElementById('btn-load-gsheets'),
  sourceBadge: document.getElementById('source-badge'),
  statusBanner: document.getElementById('status-banner'),
  tiersInput: document.getElementById('tiers-input'),
  btnRecalculate: document.getElementById('btn-recalculate'),
  toggleShipping: document.getElementById('toggle-shipping'),
  toggleExcludeOos: document.getElementById('toggle-exclude-oos'),
  emptyState: document.getElementById('empty-state'),
  resultsSection: document.getElementById('results-section'),
  kpiTotalItems: document.getElementById('kpi-total-items'),
  kpiPricedSub: document.getElementById('kpi-priced-sub'),
  kpiInstockCount: document.getElementById('kpi-instock-count'),
  kpiInstockSub: document.getElementById('kpi-instock-sub'),
  kpiInstockTotal: document.getElementById('kpi-instock-total'),
  kpiTotalSub: document.getElementById('kpi-total-sub'),
  kpiP1Total: document.getElementById('kpi-p1-total'),
  kpiP1Sub: document.getElementById('kpi-p1-sub'),
  kpiOosCount: document.getElementById('kpi-oos-count'),
  kpiOosSub: document.getElementById('kpi-oos-sub'),
  bundleTabs: document.getElementById('bundle-tabs'),
  bundleSubtitle: document.getElementById('bundle-subtitle'),
  tierPills: document.getElementById('tier-pills'),
  bundleTbody: document.getElementById('bundle-tbody'),
  btnExportCsv: document.getElementById('btn-export-csv'),
  btnCopyMd: document.getElementById('btn-copy-md'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url) {
  if (!url) return null;
  try {
    const parsed = new URL(String(url).trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

function formatMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '$0.00';
  const sign = num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCap(cap) {
  return `$${Number(cap).toLocaleString('en-US')}`;
}

function showStatus(message, type = 'info') {
  el.statusBanner.textContent = message;
  el.statusBanner.className = `status-banner ${type}`;
  el.statusBanner.classList.remove('hidden');
}

function clearStatus() {
  el.statusBanner.classList.add('hidden');
}

function parseTiersInput(raw) {
  const nums = String(raw || '')
    .split(/[,\s/]+/)
    .map(s => parseFloat(s.replace(/[^0-9.]/g, '')))
    .filter(n => Number.isFinite(n) && n > 0);
  const unique = Array.from(new Set(nums)).sort((a, b) => a - b);
  return unique.length > 0 ? unique : null;
}

/** On-demand SheetJS loader (only invoked when an .xlsx/.xls file is dropped/picked). */
function loadSheetJs() {
  if (typeof window.XLSX !== 'undefined') {
    return Promise.resolve(window.XLSX);
  }
  if (sheetJsPromise) return sheetJsPromise;

  sheetJsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SHEETJS_CDN_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.XLSX !== 'undefined') {
        resolve(window.XLSX);
      } else {
        reject(new Error('SheetJS loaded but window.XLSX was unavailable.'));
      }
    };
    script.onerror = () => {
      sheetJsPromise = null;
      reject(new Error('Failed to load SheetJS from jsDelivr CDN. Check your internet connection or export as CSV.'));
    };
    document.head.appendChild(script);
  });

  return sheetJsPromise;
}

/** Parse an Excel workbook (.xlsx/.xls) using on-demand SheetJS and our canonical CSV/column mapper. */
async function parseExcelFile(file) {
  showStatus(`Loading Excel parser (SheetJS) for "${file.name}"...`, 'info');
  const XLSX = await loadSheetJs();
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });

  const allItems = [];
  let sheetsProcessed = 0;

  for (const sheetName of wb.SheetNames) {
    if (isSummarySheet(sheetName)) continue;
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws['!ref']) continue;

    // Convert worksheet to CSV and reuse our canonical RFC-4180 parser + column mapper
    const csvText = XLSX.utils.sheet_to_csv(ws);
    const parsed = parseDelimitedText(csvText, ',', sheetName);
    if (parsed.items.length === 0) continue;

    // Preserve Excel cell hyperlinks when a link column is missing or contains display text instead of a URL
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (const item of parsed.items) {
      if (safeHref(item.link)) continue;
      const rIdx = range.s.r + (item.row - 1);
      const candidateCols = [];
      if (parsed.colMap.link !== null) candidateCols.push(range.s.c + parsed.colMap.link);
      if (parsed.colMap.item !== null) candidateCols.push(range.s.c + parsed.colMap.item);
      for (const cIdx of candidateCols) {
        const addr = XLSX.utils.encode_cell({ r: rIdx, c: cIdx });
        const cell = ws[addr];
        const target = cell?.l?.Target;
        if (target && safeHref(target)) {
          item.link = target;
          try {
            item.domain = new URL(target).hostname.toLowerCase().replace(/^www\./, '');
          } catch {
            // ignore
          }
          break;
        }
      }
    }

    // If Category column is empty on a multi-sheet workbook, fall back to the sheet tab name
    for (const item of parsed.items) {
      if (!item.category) item.category = sheetName;
    }

    allItems.push(...parsed.items);
    sheetsProcessed++;
  }

  return { items: allItems, sheetsProcessed };
}

/** Extract Google Sheets spreadsheet ID and optional gid from any standard Docs URL. */
function parseGoogleSheetsUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;

  const idMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!idMatch) return null;

  const gidMatch = trimmed.match(/[?&#]gid=(\d+)/);
  return {
    spreadsheetId: idMatch[1],
    gid: gidMatch ? gidMatch[1] : null,
  };
}

async function importGoogleSheet(rawUrl) {
  const parsed = parseGoogleSheetsUrl(rawUrl);
  if (!parsed) {
    showStatus('Could not find a valid Google Sheets ID in that URL. Paste a link like https://docs.google.com/spreadsheets/d/<ID>/edit', 'error');
    return;
  }

  let fetchUrl = `https://docs.google.com/spreadsheets/d/${parsed.spreadsheetId}/gviz/tq?tqx=out:csv`;
  if (parsed.gid) {
    fetchUrl += `&gid=${encodeURIComponent(parsed.gid)}`;
  }

  el.btnLoadGsheets.disabled = true;
  showStatus('Fetching public Google Sheet as CSV...', 'info');

  try {
    const res = await fetch(fetchUrl, { mode: 'cors' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} — make sure the Google Sheet is shared as "Anyone with the link can view".`);
    }
    const text = await res.text();
    // Google returns an HTML login page if the sheet is private
    if (/^\s*<!doctype html/i.test(text) || /<html[\s>]/i.test(text.slice(0, 300))) {
      throw new Error('This Google Sheet appears to be private. Change sharing to "Anyone with the link can view" and try again.');
    }

    const result = parseDelimitedText(text, ',', 'Google Sheet');
    if (result.items.length === 0) {
      throw new Error('The Google Sheet loaded, but no wishlist items were detected. Ensure it has an Item/Name column and a Price/Live Price column.');
    }

    loadItems(result.items, parsed.gid ? `Google Sheet (gid ${parsed.gid})` : 'Google Sheet');
    showStatus(`Imported ${result.items.length} items from Google Sheets.`, 'success');
  } catch (err) {
    const msg = err?.message || 'Unable to fetch Google Sheet.';
    const corsHint = /failed to fetch|networkerror/i.test(msg)
      ? ' Unable to reach Google Sheets (the sheet may be private or blocked by CORS). Share it as "Anyone with the link can view", or export it as CSV.'
      : '';
    showStatus(corsHint ? corsHint.trim() : msg, 'error');
  } finally {
    el.btnLoadGsheets.disabled = false;
  }
}

async function handleFileUpload(file) {
  if (!file) return;
  const name = file.name || 'wishlist';
  const lower = name.toLowerCase();

  try {
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
      const { items, sheetsProcessed } = await parseExcelFile(file);
      if (items.length === 0) {
        showStatus(`No wishlist items found in "${name}". Check that tabs have headers like Item and Live Price.`, 'error');
        return;
      }
      loadItems(items, `${name} (${sheetsProcessed} ${sheetsProcessed === 1 ? 'tab' : 'tabs'})`);
      showStatus(`Loaded ${items.length} items from "${name}".`, 'success');
    } else {
      const text = await file.text();
      const sheetName = name.replace(/\.(csv|tsv|txt)$/i, '') || 'Wishlist';
      const parsed = parseDelimitedText(text, null, sheetName);
      if (parsed.items.length === 0) {
        showStatus(`No wishlist items found in "${name}". Ensure the first row contains headers like Item and Live Price.`, 'error');
        return;
      }
      loadItems(parsed.items, name);
      showStatus(`Loaded ${parsed.items.length} items from "${name}".`, 'success');
    }
  } catch (err) {
    showStatus(`Error reading "${name}": ${err?.message || err}`, 'error');
  }
}

function loadItems(items, sourceLabel) {
  state.items = items;
  state.sourceLabel = sourceLabel;
  state.activeBundleIdx = 0;

  el.sourceBadge.textContent = `${sourceLabel} · ${items.length} items`;
  el.sourceBadge.classList.remove('hidden');

  recalculateAndRender();
}

function recalculateAndRender() {
  if (state.items.length === 0) {
    el.emptyState.classList.remove('hidden');
    el.resultsSection.classList.add('hidden');
    return;
  }

  el.emptyState.classList.add('hidden');
  el.resultsSection.classList.remove('hidden');

  state.bundles = generateDefaultAutoBundles(state.items, state.tiers, {
    includeShipping: state.includeShipping,
    excludeSoldOut: state.excludeSoldOut,
  });

  if (state.activeBundleIdx >= state.bundles.length) {
    state.activeBundleIdx = 0;
  }

  renderKpis();
  renderBundleTabs();
  renderActiveBundle();
}

function renderKpis() {
  const totalItems = state.items.length;
  let pricedCount = 0;
  let inStockCount = 0;
  let inStockTotal = 0;
  let p1InStockCount = 0;
  let p1InStockTotal = 0;
  let oosCount = 0;

  for (const it of state.items) {
    const inStock = it.inStock !== undefined ? Boolean(it.inStock) : isItemInStock(it.notes);
    const eff = effectivePrice(it, state.includeShipping);
    const hasPrice = eff !== null && eff >= 0;
    if (hasPrice) pricedCount++;

    if (!inStock) {
      oosCount++;
      continue;
    }

    inStockCount++;
    if (hasPrice) {
      inStockTotal += eff;
      if (normalizePriority(it.priority) === 1) {
        p1InStockCount++;
        p1InStockTotal += eff;
      }
    }
  }

  el.kpiTotalItems.textContent = String(totalItems);
  el.kpiPricedSub.textContent = `${pricedCount} with live price`;

  el.kpiInstockCount.textContent = String(inStockCount);
  el.kpiInstockSub.textContent = totalItems > 0
    ? `${Math.round((inStockCount / totalItems) * 100)}% of wishlist`
    : 'eligible items';

  el.kpiInstockTotal.textContent = formatMoney(inStockTotal);
  el.kpiTotalSub.textContent = state.includeShipping ? 'incl. parsed shipping' : 'excl. shipping';

  el.kpiP1Total.textContent = formatMoney(p1InStockTotal);
  el.kpiP1Sub.textContent = `${p1InStockCount} Priority 1 ${p1InStockCount === 1 ? 'item' : 'items'}`;

  el.kpiOosCount.textContent = String(oosCount);
  el.kpiOosSub.textContent = state.excludeSoldOut ? 'excluded from bundles' : 'included in bundles';
}

function renderBundleTabs() {
  el.bundleTabs.innerHTML = '';
  state.bundles.forEach((bundle, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.className = `bundle-tab${idx === state.activeBundleIdx ? ' active' : ''}`;
    btn.setAttribute('aria-selected', idx === state.activeBundleIdx ? 'true' : 'false');
    btn.textContent = bundle.name;
    btn.addEventListener('click', () => {
      state.activeBundleIdx = idx;
      renderBundleTabs();
      renderActiveBundle();
    });
    el.bundleTabs.appendChild(btn);
  });
}

function tierIndexForLabel(bundle, label) {
  const idx = bundle.tierTotals.findIndex(t => t.label === label);
  return idx >= 0 ? Math.min(idx, 3) : 0;
}

function renderPriorityBadge(priority) {
  const p = normalizePriority(priority);
  if (p === 1) return '<span class="prio-badge prio-1">P1</span>';
  if (p === 2) return '<span class="prio-badge prio-2">P2</span>';
  if (p === 3) return '<span class="prio-badge prio-3">P3</span>';
  return '<span class="prio-badge prio-unranked">Unranked</span>';
}

function renderRulePills(row) {
  const rules = parseItemRules(row);
  const pills = [];
  for (const s of rules.sets) {
    pills.push(`<span class="rule-pill rule-set">Set: ${escapeHtml(s)}</span>`);
  }
  for (const r of rules.requires) {
    pills.push(`<span class="rule-pill rule-req">Requires: ${escapeHtml(r)}</span>`);
  }
  if (rules.pickOneGroup) {
    pills.push(`<span class="rule-pill rule-pick">Pick 1: ${escapeHtml(rules.pickOneGroup)}</span>`);
  }
  return pills.length > 0 ? `<div class="rule-pills">${pills.join('')}</div>` : '<span class="kpi-sub">&mdash;</span>';
}

function renderActiveBundle() {
  const bundle = state.bundles[state.activeBundleIdx];
  if (!bundle) return;

  el.bundleSubtitle.textContent = bundle.subtitle || '';

  // Render tier summary pills
  el.tierPills.innerHTML = bundle.tierTotals
    .map((t, idx) => {
      const colorIdx = Math.min(idx, 3);
      const pillTitle = idx === 0
        ? `Core ${formatCap(t.cap)}`
        : `Cumulative ${formatCap(t.cap)}`;
      const remClass = t.remaining < 0 ? 'tier-pill-rem over-budget' : 'tier-pill-rem';
      const remText = t.remaining < 0
        ? `${formatMoney(Math.abs(t.remaining))} over cap`
        : `${formatMoney(t.remaining)} remaining`;

      return `
        <div class="tier-pill tier-idx-${colorIdx}">
          <div class="tier-pill-head">
            <span class="tier-pill-title">${escapeHtml(pillTitle)}</span>
            <span class="tier-pill-count">${t.count} ${t.count === 1 ? 'item' : 'items'}</span>
          </div>
          <div class="tier-pill-amount">${formatMoney(t.total)}</div>
          <div class="${remClass}">${escapeHtml(remText)}</div>
        </div>
      `;
    })
    .join('');

  // Render table rows
  if (!bundle.rows || bundle.rows.length === 0) {
    el.bundleTbody.innerHTML = `
      <tr>
        <td colspan="7" class="empty-row">
          No eligible priced items fit within the current budget tiers (${bundle.tiers.map(formatCap).join(', ')}).
          Try raising your budget tiers or checking that items have a Live Price.
        </td>
      </tr>
    `;
    return;
  }

  el.bundleTbody.innerHTML = bundle.rows
    .map(row => {
      const colorIdx = tierIndexForLabel(bundle, row.tier);
      const href = safeHref(row.link);
      const itemTitle = href
        ? `<a class="item-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.item)} &#8599;</a>`
        : `<span class="item-name-plain">${escapeHtml(row.item)}</span>`;
      const domainLine = row.domain
        ? `<span class="item-domain">${escapeHtml(row.domain)}</span>`
        : '';

      const shipSub = state.includeShipping && Number(row.shipping) > 0
        ? `<span class="price-ship">incl. +${formatMoney(row.shipping)} ship</span>`
        : '';

      const estSub = row.estPrice !== null && row.estPrice !== undefined && Number(row.estPrice) > Number(row.livePrice)
        ? `<span class="price-est">est. ${formatMoney(row.estPrice)}</span>`
        : '';

      const notesClass = !row.inStock ? 'notes-text notes-oos' : 'notes-text';

      return `
        <tr class="tier-idx-${colorIdx}">
          <td><span class="tier-tag">${escapeHtml(row.tier)}</span></td>
          <td>${escapeHtml(row.category || row.sheet || '—')}</td>
          <td>${itemTitle}${domainLine}</td>
          <td>${renderPriorityBadge(row.priority)}</td>
          <td>${renderRulePills(row)}</td>
          <td class="cell-price">
            <span class="price-main">${formatMoney(row.effectiveCost)}</span>
            ${shipSub}
            ${estSub}
          </td>
          <td class="${notesClass}">${escapeHtml(row.notes || '')}</td>
        </tr>
      `;
    })
    .join('');
}

function triggerDownload(filename, content, mimeType = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportSelectedBundleCsv() {
  const bundle = state.bundles[state.activeBundleIdx];
  if (!bundle) return;

  const headers = [
    'Tier',
    'Category',
    'Item',
    'Priority',
    'Live Price',
    ...(state.includeShipping ? ['Shipping', 'Effective Price'] : []),
    'Group / Rule',
    'Notes',
    'Link',
  ];

  const rows = bundle.rows.map(r => [
    r.tier,
    r.category || r.sheet || '',
    r.item,
    r.priority,
    r.livePrice !== null && r.livePrice !== undefined ? Number(r.livePrice).toFixed(2) : '',
    ...(state.includeShipping
      ? [Number(r.shipping || 0).toFixed(2), Number(r.effectiveCost || 0).toFixed(2)]
      : []),
    r.groupRule || '',
    r.notes || '',
    r.link || '',
  ]);

  const csv = serializeDelimitedText(headers, rows, ',');
  const slug = bundle.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  triggerDownload(`santas-helper-${slug || 'bundle'}.csv`, csv);
  showStatus(`Exported "${bundle.name}" (${bundle.rows.length} items) to CSV.`, 'success');
}

async function copyMarkdownSummary() {
  const bundle = state.bundles[state.activeBundleIdx];
  if (!bundle) return;

  const lines = [
    `## ${bundle.name}`,
    bundle.subtitle ? `_${bundle.subtitle}_` : '',
    '',
    '### Cumulative Tiers',
    ...bundle.tierTotals.map((t, idx) => {
      const label = idx === 0 ? `Core ${formatCap(t.cap)}` : `Cumulative ${formatCap(t.cap)}`;
      return `- **${label}:** ${formatMoney(t.total)} (${formatMoney(t.remaining)} remaining · ${t.count} items)`;
    }),
    '',
    '| Tier | Category | Item | Priority | Price | Notes |',
    '| --- | --- | --- | :---: | ---: | --- |',
    ...bundle.rows.map(r => {
      const href = safeHref(r.link);
      const itemCell = href ? `[${r.item}](${href})` : r.item;
      const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      return `| ${esc(r.tier)} | ${esc(r.category || r.sheet)} | ${esc(itemCell)} | ${esc(r.priority)} | ${formatMoney(r.effectiveCost)} | ${esc(r.notes)} |`;
    }),
    '',
  ].filter(line => line !== null);

  const md = lines.join('\n');

  try {
    await navigator.clipboard.writeText(md);
    const original = el.btnCopyMd.textContent;
    el.btnCopyMd.textContent = 'Copied!';
    setTimeout(() => {
      el.btnCopyMd.textContent = original;
    }, 1800);
    showStatus(`Copied Markdown summary for "${bundle.name}" to clipboard.`, 'success');
  } catch {
    showStatus('Clipboard access was blocked by the browser. Try exporting CSV instead.', 'error');
  }
}

function applyTiersFromInput() {
  const parsed = parseTiersInput(el.tiersInput.value);
  if (!parsed) {
    showStatus('Enter at least one positive budget tier (e.g. 150, 300, 500).', 'error');
    return;
  }
  state.tiers = parsed;
  el.tiersInput.value = parsed.join(', ');
  clearStatus();
  recalculateAndRender();
}

/* Event Wiring */
el.btnLoadSample.addEventListener('click', () => {
  const parsed = parseDelimitedText(SAMPLE_CSV, ',', 'Sample Wishlist');
  loadItems(parsed.items, 'Sample Wishlist');
  showStatus('Loaded built-in sample wishlist showcasing Set:, Requires:, and Pick 1: rules.', 'success');
});

el.btnDownloadTemplate.addEventListener('click', () => {
  triggerDownload('santas-helper-template.csv', STARTER_TEMPLATE_CSV);
  showStatus('Downloaded starter template CSV.', 'info');
});

el.dropzone.addEventListener('click', () => el.fileInput.click());
el.dropzone.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    el.fileInput.click();
  }
});

el.fileInput.addEventListener('change', e => {
  const file = e.target.files?.[0];
  if (file) handleFileUpload(file);
  e.target.value = '';
});

el.dropzone.addEventListener('dragover', e => {
  e.preventDefault();
  el.dropzone.classList.add('drag-over');
});

el.dropzone.addEventListener('dragleave', () => {
  el.dropzone.classList.remove('drag-over');
});

el.dropzone.addEventListener('drop', e => {
  e.preventDefault();
  el.dropzone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFileUpload(file);
});

el.btnLoadGsheets.addEventListener('click', () => importGoogleSheet(el.gsheetsUrl.value));
el.gsheetsUrl.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    importGoogleSheet(el.gsheetsUrl.value);
  }
});

el.btnRecalculate.addEventListener('click', applyTiersFromInput);
el.tiersInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    applyTiersFromInput();
  }
});

el.toggleShipping.addEventListener('change', () => {
  state.includeShipping = el.toggleShipping.checked;
  recalculateAndRender();
});

el.toggleExcludeOos.addEventListener('change', () => {
  state.excludeSoldOut = el.toggleExcludeOos.checked;
  recalculateAndRender();
});

el.btnExportCsv.addEventListener('click', exportSelectedBundleCsv);
el.btnCopyMd.addEventListener('click', copyMarkdownSummary);
