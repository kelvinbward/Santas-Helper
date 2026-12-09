/**
 * Santa's Helper — Secret Santa Interactive Browser App (ESM)
 *
 * Dual-mode architecture:
 *  - GitHub Pages (default): 100% static, zero-persistence, in-memory execution.
 *    Uses Web Crypto AES-256-GCM for self-contained `#reveal=...` URLs and portable
 *    encrypted ledger / `.eml` / `mailto:` downloads.
 *  - Local Docker Container / `santas-helper secret-santa serve`: automatically detects
 *    `/api/secret-santa/health` and unlocks local persistence & live SMTP/Resend email buttons.
 */

import {
  BUDGET_PRESETS,
  normalizeEventConfig,
  validateEventConfig,
  findParticipant,
} from './lib/secret-santa/schema.mjs';
import { solveSecretSanta } from './lib/secret-santa/matcher.mjs';
import { analyzeBudgetAndWishlists, suggestGiftsForRecipient } from './lib/secret-santa/budget.mjs';
import {
  generateAccessCode,
  createRevealToken,
  inspectRevealToken,
  decodeRevealToken,
  sealLedger,
} from './lib/secret-santa/crypto.mjs';
import {
  escapeHtml,
  formatMoney,
  renderAssignmentEmail,
  renderAnonymousRelayEmail,
} from './lib/secret-santa/email-renderer.mjs';
import { parseDelimitedText } from './lib/csv-adapter.mjs';

const SAMPLE_EVENT = {
  title: '2026 Holiday Secret Santa',
  exchangeDate: 'December 24, 2026',
  notes: 'Wrap gifts with the recipient name only — we will guess our Secret Santas after opening!',
  mode: 'admin',
  admin: {
    name: 'Jordan (Head Elf)',
    email: 'head-elf@example.com',
    participating: false,
  },
  budget: {
    currency: 'USD',
    min: 35,
    recommended: 50,
    max: 60,
    includeShipping: false,
    guidelines: 'Aim near $50; handmade or local gifts are always welcome.',
  },
  participants: [
    {
      id: 'alice',
      name: 'Alice Chen',
      email: 'alice@example.com',
      household: 'Chen-Patel',
      wishlistUrl: 'https://example.com/wishlists/alice',
      wishlistItems: [
        { item: 'Fellow Carter Move Mug (16 oz)', price: 35, link: 'https://fellowproducts.com', priority: 1, notes: 'Matte Black' },
        { item: 'Specialty Single-Origin Coffee Sampler', price: 24, link: '', priority: 2, notes: 'Light roast whole bean' },
      ],
      preferences: { likes: 'Pour-over coffee, ceramics, sci-fi novels', dislikes: 'Scented candles', sizes: 'Unisex M' },
    },
    {
      id: 'dev',
      name: 'Dev Patel',
      email: 'dev@example.com',
      household: 'Chen-Patel',
      wishlistItems: [
        { item: 'Wingspan Board Game', price: 52, link: 'https://stonemaiergames.com', priority: 1, notes: 'Base game' },
        { item: 'Darn Tough Merino Crew Socks', price: 26, link: '', priority: 2, notes: 'Size L' },
      ],
      preferences: { likes: 'Board games, hiking, spicy snacks', dislikes: 'Milk chocolate', sizes: 'Men L / Shoe 10.5' },
    },
    {
      id: 'maya',
      name: 'Maya Brooks',
      email: 'maya@example.com',
      household: 'Brooks',
      wishlistItems: [
        { item: 'Lodge 10.25" Cast Iron Skillet', price: 25, link: '', priority: 1, notes: 'Pre-seasoned' },
        { item: 'Salt, Fat, Acid, Heat (Hardcover)', price: 32, link: '', priority: 2, notes: '' },
      ],
      preferences: { likes: 'Cooking, gardening, cozy sweaters', dislikes: 'Coffee', sizes: 'Women S' },
    },
    {
      id: 'sam',
      name: 'Sam Brooks',
      email: 'sam@example.com',
      household: 'Brooks',
      wishlistItems: [
        { item: 'Anker MagGo 10K Power Bank', price: 54, link: '', priority: 1, notes: 'Any color' },
        { item: 'Field Notes 3-Pack Notebooks', price: 15, link: '', priority: 2, notes: 'Dot grid' },
      ],
      preferences: { likes: 'Tech gadgets, photography, tea', dislikes: 'Strong cologne', sizes: 'Unisex L' },
    },
    {
      id: 'elena',
      name: 'Elena Morales',
      email: 'elena@example.com',
      household: 'Morales',
      wishlistItems: [
        { item: 'Leuchtturm1917 A5 Dotted Journal', price: 24, link: '', priority: 1, notes: 'Forest Green' },
        { item: 'Lamy Safari Fountain Pen (Fine)', price: 29, link: '', priority: 1, notes: 'Charcoal' },
      ],
      preferences: { likes: 'Stationery, watercolor painting, matcha', dislikes: 'Nuts (allergy)', allergies: 'Tree nuts' },
    },
    {
      id: 'noah',
      name: 'Noah Kim',
      email: 'noah@example.com',
      household: 'Kim',
      wishlistItems: [
        { item: 'AeroPress Coffee Maker', price: 40, link: '', priority: 1, notes: 'Original or Clear' },
        { item: 'The Pragmatic Programmer', price: 45, link: '', priority: 2, notes: '20th Anniversary' },
      ],
      preferences: { likes: 'Espresso, vinyl records, mechanical keyboards', dislikes: 'Loud patterns', sizes: 'Unisex M' },
    },
  ],
  constraints: {
    excludeHouseholds: true,
    noReciprocalPairs: true,
    exclusions: [],
    priorYearAssignments: [
      { giver: 'alice', receiver: 'maya' },
      { giver: 'noah', receiver: 'elena' },
    ],
  },
};

const state = {
  config: normalizeEventConfig({
    participants: [
      { id: 'p1', name: '', email: '', household: '' },
      { id: 'p2', name: '', email: '', household: '' },
      { id: 'p3', name: '', email: '', household: '' },
    ],
  }),
  localServer: { available: false, emailConfigured: false, emailProvider: 'none' },
  lastDraw: null, // { assignments, revealLinks, pins, emails, ledger, passphrase }
};

const el = {
  runtimeBanner: document.getElementById('runtime-mode-banner'),
  revealView: document.getElementById('reveal-view'),
  revealPinGate: document.getElementById('reveal-pin-gate'),
  revealPinInput: document.getElementById('reveal-pin-input'),
  revealPinError: document.getElementById('reveal-pin-error'),
  revealContent: document.getElementById('reveal-content'),
  btnUnlockReveal: document.getElementById('btn-unlock-reveal'),
  btnExitReveal: document.getElementById('btn-exit-reveal'),

  organizerView: document.getElementById('organizer-view'),
  status: document.getElementById('ss-status'),
  localServerBar: document.getElementById('local-server-bar'),
  localServerDetail: document.getElementById('local-server-detail'),
  btnLocalLoadConfig: document.getElementById('btn-local-load-config'),
  btnLocalSaveConfig: document.getElementById('btn-local-save-config'),
  btnLocalLoadLedger: document.getElementById('btn-local-load-ledger'),
  btnLocalSaveLedger: document.getElementById('btn-local-save-ledger'),
  btnLocalSendAll: document.getElementById('btn-local-send-all'),

  btnLoadSample: document.getElementById('btn-load-sample'),
  importConfigInput: document.getElementById('import-config-input'),
  btnExportConfig: document.getElementById('btn-export-config'),

  title: document.getElementById('ss-title'),
  date: document.getElementById('ss-date'),
  notes: document.getElementById('ss-notes'),
  adminContactRow: document.getElementById('admin-contact-row'),
  adminName: document.getElementById('ss-admin-name'),
  adminEmail: document.getElementById('ss-admin-email'),

  presetChips: document.getElementById('budget-preset-chips'),
  currency: document.getElementById('ss-currency'),
  budgetMin: document.getElementById('ss-budget-min'),
  budgetRec: document.getElementById('ss-budget-rec'),
  budgetMax: document.getElementById('ss-budget-max'),
  budgetGuidelines: document.getElementById('ss-budget-guidelines'),
  includeShipping: document.getElementById('ss-include-shipping'),
  budgetRecBox: document.getElementById('budget-recommendation-box'),

  participantsList: document.getElementById('participants-list'),
  btnAddParticipant: document.getElementById('btn-add-participant'),

  excludeHouseholds: document.getElementById('ss-exclude-households'),
  noReciprocal: document.getElementById('ss-no-reciprocal'),
  exGiver: document.getElementById('ex-giver'),
  exTarget: document.getElementById('ex-target'),
  exMutual: document.getElementById('ex-mutual'),
  btnAddExclusion: document.getElementById('btn-add-exclusion'),
  exclusionsList: document.getElementById('exclusions-list'),

  prevGiver: document.getElementById('prev-giver'),
  prevReceiver: document.getElementById('prev-receiver'),
  btnAddPrior: document.getElementById('btn-add-prior'),
  priorList: document.getElementById('prior-list'),

  passphrase: document.getElementById('ss-passphrase'),
  protectPins: document.getElementById('ss-protect-pins'),
  btnRunDraw: document.getElementById('btn-run-draw'),
  btnDownloadLedger: document.getElementById('btn-download-ledger'),
  drawResults: document.getElementById('draw-results'),

  adminRelaySection: document.getElementById('admin-relay-section'),
  relayDirection: document.getElementById('relay-direction'),
  relaySender: document.getElementById('relay-sender'),
  relayMessage: document.getElementById('relay-message'),
  btnBuildRelay: document.getElementById('btn-build-relay'),
  relayPreview: document.getElementById('relay-preview'),
};

function showStatus(msg, type = 'info') {
  el.status.textContent = msg;
  el.status.className = `status-banner status-${type}`;
  el.status.classList.remove('hidden');
}

function downloadFile(filename, content, mimeType) {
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

// ---------------------------------------------------------------------------
// Local Docker Server Auto-Detection (gracefully absent on GitHub Pages)
// ---------------------------------------------------------------------------

async function probeLocalServer() {
  if (location.protocol === 'file:') return;
  try {
    const res = await fetch('/api/secret-santa/health', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.localMode) return;
    state.localServer = {
      available: true,
      emailConfigured: Boolean(data.emailConfigured),
      emailProvider: data.emailProvider || 'none',
    };
    el.localServerBar.classList.remove('hidden');
    el.localServerDetail.textContent = `Local saving enabled. Direct email sending: ${
      data.emailConfigured ? 'Ready' : 'Not configured yet (see .env.example)'
    }.`;
    el.runtimeBanner.innerHTML =
      '<strong>Local App Connected:</strong> You can save your group locally and send Secret Santa emails directly from this page.';
  } catch {
    // Expected on GitHub Pages (static host has no /api/secret-santa/health)
  }
}

// ---------------------------------------------------------------------------
// Reveal Link View (#reveal=...)
// ---------------------------------------------------------------------------

let activeRevealToken = '';

function renderRevealCard(payload) {
  const event = payload.event || {};
  const budget = event.budget || { currency: 'USD', min: 35, recommended: 50, max: 60 };
  const receiver = payload.receiver || {};
  const prefs = receiver.preferences || {};
  const items = Array.isArray(receiver.wishlistItems) ? receiver.wishlistItems : [];
  const suggestion = suggestGiftsForRecipient(items, budget);
  const hasAdmin = event.mode === 'admin' && event.admin?.email;

  const prefRows = [
    ['Likes', prefs.likes],
    ['Dislikes', prefs.dislikes],
    ['Sizes', prefs.sizes],
    ['Allergies', prefs.allergies],
    ['Shipping Address', prefs.shippingAddress],
    ['Notes', prefs.notes],
  ].filter(([, v]) => Boolean(v));

  el.revealContent.innerHTML = `
    <div class="reveal-hero">
      <p class="reveal-eyebrow">${escapeHtml(event.title || 'Secret Santa')}${event.exchangeDate ? ` &middot; ${escapeHtml(event.exchangeDate)}` : ''}</p>
      <p class="reveal-sub">Hi <strong>${escapeHtml(payload.giver?.name || 'Secret Santa')}</strong>, you are shopping for:</p>
      <div class="reveal-name">${escapeHtml(receiver.name || 'Your Recipient')}</div>
    </div>

    <div class="reveal-grid">
      <div class="reveal-box">
        <h3>Budget Guidelines</h3>
        <p><strong>${escapeHtml(formatMoney(budget.min, budget.currency))} &ndash; ${escapeHtml(formatMoney(budget.max, budget.currency))}</strong>
        (Recommended: <strong>${escapeHtml(formatMoney(budget.recommended, budget.currency))}</strong>)</p>
        <p class="field-hint">Shipping ${budget.includeShipping ? 'included in' : 'excluded from'} cap.</p>
        ${budget.guidelines ? `<p>${escapeHtml(budget.guidelines)}</p>` : ''}
      </div>

      <div class="reveal-box">
        <h3>Preferences &amp; Details</h3>
        ${
          prefRows.length
            ? `<dl class="pref-dl">${prefRows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>`
            : '<p class="field-hint">No extra preferences listed yet.</p>'
        }
      </div>
    </div>

    <div class="reveal-box" style="margin-top: 16px;">
      <h3>${escapeHtml(receiver.name)}'s Wishlist</h3>
      ${
        receiver.wishlistUrl
          ? `<p><a href="${escapeHtml(receiver.wishlistUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-teal">Open External Wishlist &rarr;</a></p>`
          : ''
      }
      ${
        items.length
          ? `<ul class="reveal-wishlist">${items
              .map((w) => {
                const label = w.link
                  ? `<a href="${escapeHtml(w.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(w.item)}</a>`
                  : `<strong>${escapeHtml(w.item)}</strong>`;
                const price = w.price !== null ? ` <span class="badge">${escapeHtml(formatMoney(w.price, budget.currency))}</span>` : '';
                const note = w.notes ? ` <span class="field-hint">&mdash; ${escapeHtml(w.notes)}</span>` : '';
                return `<li>${label}${price}${note}</li>`;
              })
              .join('')}</ul>`
          : '<p class="field-hint">No inline wishlist items attached.</p>'
      }
      ${
        suggestion.items.length
          ? `<p class="budget-fit-note"><strong>Budget-Fit Gift Idea:</strong> ${escapeHtml(
              suggestion.items.map((i) => i.item).join(' + ')
            )} (${escapeHtml(formatMoney(suggestion.total, budget.currency))})</p>`
          : ''
      }
    </div>

    ${
      hasAdmin
        ? `<div class="reveal-box reveal-relay-box" style="margin-top: 16px;">
            <h3>Need to Ask an Anonymous Question?</h3>
            <p>Contact <strong>${escapeHtml(event.admin.name || 'the Head Elf')}</strong> (${escapeHtml(event.admin.email)}). They will pass your question to ${escapeHtml(receiver.name)} without revealing your identity.</p>
            <a class="btn btn-primary" href="mailto:${encodeURIComponent(event.admin.email)}?subject=${encodeURIComponent(
              `Anonymous Question for ${event.title}`
            )}&body=${encodeURIComponent(`Hi ${event.admin.name || 'Head Elf'},\n\nCould you anonymously ask ${receiver.name} the following question for me?\n\nQuestion: `)}">Email Head Elf Anonymously</a>
          </div>`
        : `<p class="field-hint" style="margin-top: 16px;">This draw was run in <strong>Blind Mode</strong> — nobody knows who drew whom. Keep it a secret!</p>`
    }
  `;
  el.revealContent.classList.remove('hidden');
}

async function checkRevealHash() {
  const hash = location.hash || '';
  if (!hash.startsWith('#reveal=')) {
    el.revealView.classList.add('hidden');
    el.organizerView.classList.remove('hidden');
    return;
  }

  activeRevealToken = decodeURIComponent(hash.slice('#reveal='.length));
  el.organizerView.classList.add('hidden');
  el.revealView.classList.remove('hidden');
  el.revealContent.classList.add('hidden');
  el.revealPinError.classList.add('hidden');

  try {
    const info = inspectRevealToken(activeRevealToken);
    if (info.requiresPin) {
      el.revealPinGate.classList.remove('hidden');
      el.revealPinInput.focus();
    } else {
      el.revealPinGate.classList.add('hidden');
      const payload = await decodeRevealToken(activeRevealToken);
      renderRevealCard(payload);
    }
  } catch (err) {
    el.revealPinGate.classList.add('hidden');
    el.revealContent.innerHTML = `<div class="status-banner status-error">${escapeHtml(err.message)}</div>`;
    el.revealContent.classList.remove('hidden');
  }
}

el.btnUnlockReveal.addEventListener('click', async () => {
  const pin = el.revealPinInput.value.trim();
  el.revealPinError.classList.add('hidden');
  try {
    const payload = await decodeRevealToken(activeRevealToken, pin);
    el.revealPinGate.classList.add('hidden');
    renderRevealCard(payload);
  } catch (err) {
    el.revealPinError.textContent = err.message === 'PIN_REQUIRED' ? 'Please enter your access code.' : 'Invalid access code. Please check and try again.';
    el.revealPinError.classList.remove('hidden');
  }
});

el.btnExitReveal.addEventListener('click', () => {
  history.replaceState(null, '', location.pathname);
  checkRevealHash();
});

// ---------------------------------------------------------------------------
// Organizer UI Synchronization & Rendering
// ---------------------------------------------------------------------------

function syncFormFromState() {
  const c = state.config;
  el.title.value = c.title;
  el.date.value = c.exchangeDate;
  el.notes.value = c.notes;

  document.querySelectorAll('input[name="ss-mode"]').forEach((r) => {
    r.checked = r.value === c.mode;
  });
  el.adminContactRow.classList.toggle('hidden', c.mode !== 'admin');
  el.adminName.value = c.admin.name;
  el.adminEmail.value = c.admin.email;

  el.currency.value = c.budget.currency;
  el.budgetMin.value = c.budget.min;
  el.budgetRec.value = c.budget.recommended;
  el.budgetMax.value = c.budget.max;
  el.budgetGuidelines.value = c.budget.guidelines;
  el.includeShipping.checked = c.budget.includeShipping;

  el.excludeHouseholds.checked = c.constraints.excludeHouseholds;
  el.noReciprocal.checked = c.constraints.noReciprocalPairs;

  renderParticipants();
  renderConstraintControls();
  renderBudgetAnalysis();
}

function readTopFieldsToState() {
  const checkedMode = document.querySelector('input[name="ss-mode"]:checked')?.value || 'blind';
  state.config.title = el.title.value.trim() || 'Secret Santa Gift Exchange';
  state.config.exchangeDate = el.date.value.trim();
  state.config.notes = el.notes.value.trim();
  state.config.mode = checkedMode;
  state.config.admin.name = el.adminName.value.trim();
  state.config.admin.email = el.adminEmail.value.trim();

  state.config.budget.currency = (el.currency.value.trim() || 'USD').toUpperCase();
  state.config.budget.min = Number(el.budgetMin.value) || 0;
  state.config.budget.recommended = Number(el.budgetRec.value) || 0;
  state.config.budget.max = Number(el.budgetMax.value) || 0;
  state.config.budget.guidelines = el.budgetGuidelines.value.trim();
  state.config.budget.includeShipping = el.includeShipping.checked;

  state.config.constraints.excludeHouseholds = el.excludeHouseholds.checked;
  state.config.constraints.noReciprocalPairs = el.noReciprocal.checked;

  el.adminContactRow.classList.toggle('hidden', checkedMode !== 'admin');
  renderBudgetAnalysis();
}

function renderBudgetPresets() {
  el.presetChips.innerHTML = BUDGET_PRESETS.map(
    (p) =>
      `<button type="button" class="chip-btn" data-preset="${escapeHtml(p.id)}" title="${escapeHtml(p.description)}">${escapeHtml(p.label)} ($${p.recommended})</button>`
  ).join('');

  el.presetChips.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = BUDGET_PRESETS.find((p) => p.id === btn.dataset.preset);
      if (!preset) return;
      state.config.budget.min = preset.min;
      state.config.budget.recommended = preset.recommended;
      state.config.budget.max = preset.max;
      el.budgetMin.value = preset.min;
      el.budgetRec.value = preset.recommended;
      el.budgetMax.value = preset.max;
      renderBudgetAnalysis();
    });
  });
}

function renderBudgetAnalysis() {
  const analysis = analyzeBudgetAndWishlists(state.config);
  const warnings = analysis.participantReadiness.filter((r) => r.status === 'over-budget');
  if (!analysis.suggestedBudget && warnings.length === 0) {
    el.budgetRecBox.classList.add('hidden');
    return;
  }

  let html = '';
  if (analysis.suggestedBudget) {
    const sb = analysis.suggestedBudget;
    html += `<div class="budget-rec-row">
      <span><strong>Wishlist-Based Budget Suggestion:</strong> ${escapeHtml(analysis.currency)} ${sb.min}&ndash;${sb.max} (Recommended: ${sb.recommended}) &mdash; ${escapeHtml(sb.reason)}</span>
      <button type="button" id="btn-apply-suggested-budget" class="btn btn-secondary">Apply Suggestion</button>
    </div>`;
  }
  if (warnings.length > 0) {
    html += `<ul class="budget-warn-list">${warnings.map((w) => `<li><strong>${escapeHtml(w.name)}:</strong> ${escapeHtml(w.message)}</li>`).join('')}</ul>`;
  }
  el.budgetRecBox.innerHTML = html;
  el.budgetRecBox.classList.remove('hidden');

  const applyBtn = document.getElementById('btn-apply-suggested-budget');
  if (applyBtn && analysis.suggestedBudget) {
    applyBtn.addEventListener('click', () => {
      state.config.budget.min = analysis.suggestedBudget.min;
      state.config.budget.recommended = analysis.suggestedBudget.recommended;
      state.config.budget.max = analysis.suggestedBudget.max;
      el.budgetMin.value = state.config.budget.min;
      el.budgetRec.value = state.config.budget.recommended;
      el.budgetMax.value = state.config.budget.max;
      renderBudgetAnalysis();
    });
  }
}

function renderParticipants() {
  el.participantsList.innerHTML = '';

  state.config.participants.forEach((p, idx) => {
    const card = document.createElement('div');
    card.className = 'participant-card';
    card.innerHTML = `
      <div class="participant-row">
        <input type="text" class="text-input" data-field="name" placeholder="Full Name" value="${escapeHtml(p.name)}">
        <input type="email" class="text-input" data-field="email" placeholder="email@example.com" value="${escapeHtml(p.email)}">
        <input type="text" class="text-input" data-field="household" placeholder="Household / Couple (optional)" value="${escapeHtml(p.household)}">
        <button type="button" class="btn btn-secondary btn-remove-p" title="Remove participant">&times;</button>
      </div>
      <details class="participant-details">
        <summary>Wishlist &amp; Preferences (${p.wishlistItems.length} item${p.wishlistItems.length === 1 ? '' : 's'}${p.wishlistUrl ? ' + link' : ''})</summary>
        <div class="ss-grid-2" style="margin-top: 10px;">
          <div>
            <label class="field-label">Wishlist Link (Amazon, Google Sheet, etc.)</label>
            <input type="url" class="text-input" data-field="wishlistUrl" placeholder="https://..." value="${escapeHtml(p.wishlistUrl)}">
          </div>
          <div>
            <label class="field-label">Or Upload a Wishlist File (.csv)</label>
            <input type="file" class="text-input csv-wl-input" accept=".csv,.tsv,text/csv">
          </div>
        </div>
        <div style="margin-top: 10px;">
          <label class="field-label">Gift Ideas (one per line: <code>Gift Name | Price | Link</code>)</label>
          <textarea class="text-input wl-textarea" rows="3" placeholder="Coffee Mug | 28 | https://...">${escapeHtml(
            p.wishlistItems.map((w) => [w.item, w.price ?? '', w.link || ''].filter((x, i) => i === 0 || x !== '').join(' | ')).join('\n')
          )}</textarea>
        </div>
        <div class="ss-grid-3" style="margin-top: 10px;">
          <input type="text" class="text-input" data-pref="likes" placeholder="Likes / Hobbies" value="${escapeHtml(p.preferences.likes)}">
          <input type="text" class="text-input" data-pref="dislikes" placeholder="Dislikes / Allergies" value="${escapeHtml(p.preferences.dislikes)}">
          <input type="text" class="text-input" data-pref="sizes" placeholder="Sizes / Shipping Notes" value="${escapeHtml(p.preferences.sizes)}">
        </div>
      </details>
    `;

    card.querySelectorAll('input[data-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        p[inp.dataset.field] = inp.value.trim();
        if (inp.dataset.field === 'name') renderConstraintControls();
      });
    });

    card.querySelectorAll('input[data-pref]').forEach((inp) => {
      inp.addEventListener('input', () => {
        p.preferences[inp.dataset.pref] = inp.value.trim();
      });
    });

    const wlArea = card.querySelector('.wl-textarea');
    wlArea.addEventListener('change', () => {
      p.wishlistItems = wlArea.value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [item, priceRaw, link] = line.split('|').map((s) => s.trim());
          const price = priceRaw && Number.isFinite(Number(priceRaw.replace(/[$,]/g, ''))) ? Number(priceRaw.replace(/[$,]/g, '')) : null;
          return { item, price, link: link || '', priority: 'Unranked', notes: '' };
        });
      renderBudgetAnalysis();
    });

    const csvInput = card.querySelector('.csv-wl-input');
    csvInput.addEventListener('change', async () => {
      const file = csvInput.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = parseDelimitedText(text);
      const imported = parsed.items.map((it) => ({
        item: it.item,
        price: it.livePrice ?? it.estPrice ?? null,
        link: it.link || '',
        priority: it.priority ?? 'Unranked',
        notes: it.notes || '',
      }));
      p.wishlistItems = [...p.wishlistItems, ...imported];
      renderParticipants();
      renderBudgetAnalysis();
      showStatus(`Imported ${imported.length} wishlist item(s) for ${p.name || 'participant'}.`, 'success');
    });

    card.querySelector('.btn-remove-p').addEventListener('click', () => {
      state.config.participants.splice(idx, 1);
      renderParticipants();
      renderConstraintControls();
      renderBudgetAnalysis();
    });

    el.participantsList.appendChild(card);
  });
}

function renderConstraintControls() {
  const opts = state.config.participants
    .map((p, i) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name || `Participant ${i + 1}`)}</option>`)
    .join('');

  el.exGiver.innerHTML = opts;
  el.exTarget.innerHTML = opts;
  el.prevGiver.innerHTML = opts;
  el.prevReceiver.innerHTML = opts;
  el.relaySender.innerHTML = opts;

  const nameOf = (ref) => findParticipant(state.config.participants, ref)?.name || ref;

  el.exclusionsList.innerHTML = (state.config.constraints.exclusions || [])
    .map((ex, idx) => {
      const label = Array.isArray(ex.pair)
        ? `${escapeHtml(nameOf(ex.pair[0]))} &harr; ${escapeHtml(nameOf(ex.pair[1]))} (mutual)`
        : `${escapeHtml(nameOf(ex.giver))} &rarr; cannot draw ${escapeHtml(nameOf(ex.cannotDraw))}`;
      return `<li><span>${label}</span><button type="button" class="link-btn" data-remove-ex="${idx}">Remove</button></li>`;
    })
    .join('');

  el.exclusionsList.querySelectorAll('[data-remove-ex]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.config.constraints.exclusions.splice(Number(btn.dataset.removeEx), 1);
      renderConstraintControls();
    });
  });

  el.priorList.innerHTML = (state.config.constraints.priorYearAssignments || [])
    .map(
      (pr, idx) =>
        `<li><span>${escapeHtml(nameOf(pr.giver))} drew ${escapeHtml(nameOf(pr.receiver))}</span><button type="button" class="link-btn" data-remove-prior="${idx}">Remove</button></li>`
    )
    .join('');

  el.priorList.querySelectorAll('[data-remove-prior]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.config.constraints.priorYearAssignments.splice(Number(btn.dataset.removePrior), 1);
      renderConstraintControls();
    });
  });
}

// ---------------------------------------------------------------------------
// Draw Execution & Distribution UI
// ---------------------------------------------------------------------------

async function runDraw() {
  readTopFieldsToState();
  const normalized = normalizeEventConfig(state.config);
  state.config = normalized;

  const validation = validateEventConfig(normalized);
  if (!validation.valid) {
    showStatus(`Please fix errors before drawing: ${validation.errors.join(' | ')}`, 'error');
    return;
  }

  const solved = solveSecretSanta(normalized);
  if (!solved.ok) {
    showStatus(solved.error, 'error');
    return;
  }

  const baseUrl = `${location.origin}${location.pathname}`;
  const usePins = el.protectPins.checked;
  const revealLinks = {};
  const pins = {};

  for (const a of solved.assignments) {
    const pin = usePins ? generateAccessCode(2, 4) : '';
    pins[a.giverId] = pin;
    const token = await createRevealToken(
      {
        event: {
          title: normalized.title,
          exchangeDate: normalized.exchangeDate,
          notes: normalized.notes,
          mode: normalized.mode,
          admin: normalized.admin,
          budget: normalized.budget,
        },
        giver: { name: a.giver.name },
        receiver: a.receiver,
      },
      pin
    );
    revealLinks[a.giverId] = `${baseUrl}#reveal=${token}`;
  }

  const { ledger, passphrase } = await sealLedger(normalized, solved.assignments, {
    passphrase: el.passphrase.value.trim(),
    revealLinks,
  });

  const emails = solved.assignments.map((a) => ({
    giverId: a.giverId,
    giverName: a.giver.name,
    giverEmail: a.giver.email,
    receiverName: a.receiver.name,
    revealUrl: revealLinks[a.giverId],
    pin: pins[a.giverId],
    email: renderAssignmentEmail({
      event: normalized,
      giver: a.giver,
      receiver: a.receiver,
      revealUrl: revealLinks[a.giverId],
    }),
  }));

  state.lastDraw = { assignments: solved.assignments, revealLinks, pins, emails, ledger, passphrase };

  el.btnDownloadLedger.classList.remove('hidden');
  if (state.localServer.available) {
    el.btnLocalSaveLedger.classList.remove('hidden');
    if (state.localServer.emailConfigured) {
      el.btnLocalSendAll.classList.remove('hidden');
    }
  }

  renderDrawResults();
  showStatus(
    `Names drawn (${normalized.mode === 'blind' ? 'Blind Mode — matches hidden' : 'Head Elf Mode'})! Save this backup password if you download a backup file: ${passphrase}`,
    'success'
  );
}

function renderDrawResults() {
  const draw = state.lastDraw;
  if (!draw) return;
  const isAdmin = state.config.mode === 'admin';

  el.adminRelaySection.classList.toggle('hidden', !isAdmin);

  const rowsHtml = draw.emails
    .map(
      (item, idx) => `
      <tr>
        <td><strong>${escapeHtml(item.giverName)}</strong><br><span class="field-hint">${escapeHtml(item.giverEmail || 'No email')}</span></td>
        <td>${
          isAdmin
            ? `<span class="admin-reveal-cell" data-revealed="0">
                 <span class="sealed-mask">Hidden (click Reveal)</span>
                 <button type="button" class="link-btn btn-toggle-cell" data-name="${escapeHtml(item.receiverName)}">Reveal</button>
               </span>`
            : `<span class="badge">Sealed (Blind Mode)</span>`
        }</td>
        <td>${item.pin ? `<code>${escapeHtml(item.pin)}</code>` : '<span class="field-hint">Instant link</span>'}</td>
        <td class="action-cell">
          <button type="button" class="btn btn-secondary btn-copy-link" data-idx="${idx}">Copy Reveal Link</button>
          ${item.giverEmail ? `<a class="btn btn-teal" href="${escapeHtml(item.email.mailtoUrl)}">Open Email</a>` : ''}
          <button type="button" class="btn btn-secondary btn-dl-eml" data-idx="${idx}">.eml</button>
        </td>
      </tr>`
    )
    .join('');

  el.drawResults.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Giver</th>
            <th>Assigned Recipient</th>
            <th>Access Code</th>
            <th>Distribute</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
  el.drawResults.classList.remove('hidden');

  el.drawResults.querySelectorAll('.btn-toggle-cell').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wrap = btn.closest('.admin-reveal-cell');
      const mask = wrap.querySelector('.sealed-mask');
      const shown = wrap.dataset.revealed === '1';
      wrap.dataset.revealed = shown ? '0' : '1';
      mask.textContent = shown ? 'Hidden (click Reveal)' : btn.dataset.name;
      btn.textContent = shown ? 'Reveal' : 'Hide';
    });
  });

  el.drawResults.querySelectorAll('.btn-copy-link').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = draw.emails[Number(btn.dataset.idx)];
      await navigator.clipboard.writeText(item.revealUrl);
      const orig = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = orig), 1500);
    });
  });

  el.drawResults.querySelectorAll('.btn-dl-eml').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = draw.emails[Number(btn.dataset.idx)];
      downloadFile(`for-${item.giverId}.eml`, item.email.eml, 'message/rfc822');
    });
  });
}

// ---------------------------------------------------------------------------
// Anonymous Q&A Relay (Trusted Admin Mode)
// ---------------------------------------------------------------------------

el.btnBuildRelay.addEventListener('click', () => {
  if (!state.lastDraw || state.config.mode !== 'admin') return;
  const direction = el.relayDirection.value;
  const senderId = el.relaySender.value;
  const message = el.relayMessage.value.trim();
  if (!message) {
    showStatus('Enter a message to relay.', 'error');
    return;
  }

  const pair =
    direction === 'question'
      ? state.lastDraw.assignments.find((a) => a.giverId === senderId)
      : state.lastDraw.assignments.find((a) => a.receiverId === senderId);

  if (!pair) {
    showStatus('Could not find matching assignment for the selected participant.', 'error');
    return;
  }

  const target = direction === 'question' ? pair.receiver : pair.giver;
  const receiverName = direction === 'answer' ? pair.receiver.name : '';

  const relay = renderAnonymousRelayEmail({
    direction,
    event: state.config,
    target,
    receiverName,
    message,
  });

  el.relayPreview.innerHTML = `
    <div class="reveal-box">
      <p><strong>To:</strong> ${escapeHtml(target.name)} &lt;${escapeHtml(target.email || 'no-email')}&gt;</p>
      <p><strong>Subject:</strong> ${escapeHtml(relay.subject)}</p>
      <pre class="relay-pre">${escapeHtml(relay.text)}</pre>
      <div class="hero-actions" style="justify-content: flex-start; margin-top: 10px;">
        ${target.email ? `<a class="btn btn-teal" href="${escapeHtml(relay.mailtoUrl)}">Open in Email Client</a>` : ''}
        <button type="button" id="btn-dl-relay-eml" class="btn btn-secondary">Download .eml</button>
        ${
          state.localServer.available && state.localServer.emailConfigured && target.email
            ? '<button type="button" id="btn-send-relay-local" class="btn btn-primary">Send via Local Server</button>'
            : ''
        }
      </div>
    </div>
  `;
  el.relayPreview.classList.remove('hidden');

  document.getElementById('btn-dl-relay-eml')?.addEventListener('click', () => {
    downloadFile(`relay-${direction}-${target.id}.eml`, relay.eml, 'message/rfc822');
  });

  document.getElementById('btn-send-relay-local')?.addEventListener('click', async () => {
    const res = await fetch('/api/secret-santa/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(relay),
    });
    const data = await res.json();
    if (data.ok) {
      showStatus(`Sent anonymous ${direction} email to ${target.name}.`, 'success');
    } else {
      showStatus(`Send failed: ${data.error}`, 'error');
    }
  });
});

// ---------------------------------------------------------------------------
// Event Listeners
// ---------------------------------------------------------------------------

['input', 'change'].forEach((evt) => {
  [el.title, el.date, el.notes, el.adminName, el.adminEmail, el.currency, el.budgetMin, el.budgetRec, el.budgetMax, el.budgetGuidelines, el.includeShipping, el.excludeHouseholds, el.noReciprocal].forEach((node) => {
    node.addEventListener(evt, readTopFieldsToState);
  });
});

document.querySelectorAll('input[name="ss-mode"]').forEach((r) => {
  r.addEventListener('change', readTopFieldsToState);
});

el.btnLoadSample.addEventListener('click', () => {
  state.config = normalizeEventConfig(structuredClone(SAMPLE_EVENT));
  syncFormFromState();
  showStatus('Loaded 6-person sample group with households, wishlists, and prior-year constraints.', 'success');
});

el.btnAddParticipant.addEventListener('click', () => {
  state.config.participants.push({
    id: `p-${Date.now().toString(36)}`,
    name: '',
    email: '',
    household: '',
    wishlistUrl: '',
    wishlistFile: '',
    wishlistItems: [],
    preferences: { likes: '', dislikes: '', sizes: '', allergies: '', shippingAddress: '', notes: '' },
  });
  renderParticipants();
  renderConstraintControls();
});

el.btnAddExclusion.addEventListener('click', () => {
  const g = el.exGiver.value;
  const t = el.exTarget.value;
  if (!g || !t || g === t) return;
  if (el.exMutual.checked) {
    state.config.constraints.exclusions.push({ pair: [g, t] });
  } else {
    state.config.constraints.exclusions.push({ giver: g, cannotDraw: t });
  }
  renderConstraintControls();
});

el.btnAddPrior.addEventListener('click', () => {
  const g = el.prevGiver.value;
  const r = el.prevReceiver.value;
  if (!g || !r || g === r) return;
  state.config.constraints.priorYearAssignments.push({ giver: g, receiver: r });
  renderConstraintControls();
});

el.btnExportConfig.addEventListener('click', () => {
  readTopFieldsToState();
  downloadFile('secret-santa.config.json', JSON.stringify(state.config, null, 2), 'application/json');
});

el.importConfigInput.addEventListener('change', async () => {
  const file = el.importConfigInput.files?.[0];
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    state.config = normalizeEventConfig(raw);
    syncFormFromState();
    showStatus(`Loaded config "${state.config.title}" (${state.config.participants.length} participants).`, 'success');
  } catch (err) {
    showStatus(`Failed to import config JSON: ${err.message}`, 'error');
  }
});

el.btnRunDraw.addEventListener('click', runDraw);

el.btnDownloadLedger.addEventListener('click', () => {
  if (!state.lastDraw) return;
  downloadFile('secret-santa.ledger.json', JSON.stringify(state.lastDraw.ledger, null, 2), 'application/json');
});

// Local Docker Server actions
el.btnLocalSaveConfig.addEventListener('click', async () => {
  readTopFieldsToState();
  const res = await fetch('/api/secret-santa/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: state.config }),
  });
  const data = await res.json();
  showStatus(data.ok ? `Saved config to local container (${data.path}).` : `Save failed: ${data.error}`, data.ok ? 'success' : 'error');
});

el.btnLocalLoadConfig.addEventListener('click', async () => {
  const res = await fetch('/api/secret-santa/config');
  const data = await res.json();
  if (!data.ok) {
    showStatus(data.error, 'error');
    return;
  }
  state.config = normalizeEventConfig(data.config);
  syncFormFromState();
  showStatus('Loaded saved config from local container.', 'success');
});

el.btnLocalSaveLedger.addEventListener('click', async () => {
  if (!state.lastDraw) return;
  const res = await fetch('/api/secret-santa/ledger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ledger: state.lastDraw.ledger }),
  });
  const data = await res.json();
  showStatus(data.ok ? `Saved encrypted ledger to local container (${data.path}).` : `Save failed: ${data.error}`, data.ok ? 'success' : 'error');
});

el.btnLocalLoadLedger.addEventListener('click', async () => {
  const res = await fetch('/api/secret-santa/ledger');
  const data = await res.json();
  if (!data.ok) {
    showStatus(data.error, 'error');
    return;
  }
  state.config = normalizeEventConfig(data.ledger.event);
  syncFormFromState();
  showStatus(`Loaded event metadata from saved local ledger (${data.ledger.mode} mode).`, 'success');
});

el.btnLocalSendAll.addEventListener('click', async () => {
  if (!state.lastDraw) return;
  const messages = state.lastDraw.emails.filter((e) => e.giverEmail).map((e) => e.email);
  const res = await fetch('/api/secret-santa/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
  const data = await res.json();
  showStatus(
    data.ok ? `Dispatched ${data.sentCount} assignment email(s) via local server!` : `Send failed: ${data.error}`,
    data.ok ? 'success' : 'error'
  );
});

// Initialize
window.addEventListener('hashchange', checkRevealHash);
renderBudgetPresets();
syncFormFromState();
probeLocalServer();
checkRevealHash();
