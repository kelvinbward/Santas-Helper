/**
 * Canonical data contracts, normalization, and validation for Secret Santa.
 * Pure zero-dependency ESM — safe for both Node.js CLI and browser (GitHub Pages).
 */

export const SECRET_SANTA_MODES = ['blind', 'admin'];

export const BUDGET_PRESETS = [
  {
    id: 'cozy',
    label: 'Stocking Stuffer / Cozy',
    min: 15,
    recommended: 25,
    max: 30,
    description: 'Small thoughtful gifts, treats, books, or handmade items.',
  },
  {
    id: 'classic',
    label: 'Classic Exchange',
    min: 35,
    recommended: 50,
    max: 60,
    description: 'Most popular tier for friend groups, coworkers, and families.',
  },
  {
    id: 'generous',
    label: 'Generous Tier',
    min: 60,
    recommended: 75,
    max: 100,
    description: 'Room for mid-range tech, apparel, board games, or curated sets.',
  },
  {
    id: 'splurge',
    label: 'Splurge / Big Gift',
    min: 100,
    recommended: 125,
    max: 150,
    description: 'High-impact gifts or multi-item bundles from a wishlist.',
  },
];

export const DEFAULT_BUDGET = {
  currency: 'USD',
  min: 35,
  recommended: 50,
  max: 60,
  includeShipping: false,
  guidelines: 'Aim near the recommended target; handmade or thoughtful gifts are always welcome.',
};

/**
 * Slugify a participant name into a stable identifier when id is omitted.
 * @param {string} name
 * @param {number} index
 * @returns {string}
 */
export function slugifyParticipantId(name, index = 0) {
  const base = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `participant-${index + 1}`;
}

/**
 * Basic email syntax check (lenient enough for real-world addresses, strict enough to catch typos).
 * @param {string} email
 * @returns {boolean}
 */
export function isValidEmail(email) {
  const s = String(email || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

/**
 * Normalize a single inline wishlist item.
 * @param {object|string} raw
 * @returns {object}
 */
export function normalizeWishlistItem(raw) {
  if (typeof raw === 'string') {
    return {
      item: raw.trim(),
      price: null,
      link: '',
      priority: 'Unranked',
      notes: '',
    };
  }
  const priceNum =
    raw?.price !== undefined && raw?.price !== null && raw?.price !== ''
      ? Number(raw.price)
      : raw?.livePrice !== undefined && raw?.livePrice !== null && raw?.livePrice !== ''
        ? Number(raw.livePrice)
        : raw?.estPrice !== undefined && raw?.estPrice !== null && raw?.estPrice !== ''
          ? Number(raw.estPrice)
          : null;

  return {
    item: String(raw?.item || raw?.name || raw?.title || '').trim(),
    price: Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum * 100) / 100 : null,
    link: String(raw?.link || raw?.url || '').trim(),
    priority: raw?.priority ?? 'Unranked',
    notes: String(raw?.notes || '').trim(),
  };
}

/**
 * Normalize a raw Secret Santa event configuration into a canonical object.
 * @param {object} raw
 * @returns {object}
 */
export function normalizeEventConfig(raw = {}) {
  const mode = SECRET_SANTA_MODES.includes(raw.mode) ? raw.mode : 'blind';

  const rawBudget = raw.budget || {};
  const min = rawBudget.min !== undefined && rawBudget.min !== null && rawBudget.min !== ''
    ? Number(rawBudget.min)
    : DEFAULT_BUDGET.min;
  const max = rawBudget.max !== undefined && rawBudget.max !== null && rawBudget.max !== ''
    ? Number(rawBudget.max)
    : DEFAULT_BUDGET.max;
  const recommended =
    rawBudget.recommended !== undefined && rawBudget.recommended !== null && rawBudget.recommended !== ''
      ? Number(rawBudget.recommended)
      : Math.round(((Number.isFinite(min) ? min : 0) + (Number.isFinite(max) ? max : 50)) / 2);

  const budget = {
    currency: String(rawBudget.currency || DEFAULT_BUDGET.currency).toUpperCase(),
    min: Number.isFinite(min) && min >= 0 ? min : DEFAULT_BUDGET.min,
    recommended: Number.isFinite(recommended) && recommended >= 0 ? recommended : DEFAULT_BUDGET.recommended,
    max: Number.isFinite(max) && max >= 0 ? max : DEFAULT_BUDGET.max,
    includeShipping: Boolean(rawBudget.includeShipping),
    guidelines: String(rawBudget.guidelines ?? DEFAULT_BUDGET.guidelines).trim(),
  };

  const seenIds = new Set();
  const participants = Array.isArray(raw.participants)
    ? raw.participants.map((p, idx) => {
        const name = String(p?.name || '').trim();
        let id = String(p?.id || '').trim() || slugifyParticipantId(name, idx);
        while (seenIds.has(id)) {
          id = `${id}-${idx + 1}`;
        }
        seenIds.add(id);

        const prefs = p?.preferences || {};
        const wishlistItems = Array.isArray(p?.wishlistItems)
          ? p.wishlistItems.map(normalizeWishlistItem).filter((w) => w.item.length > 0)
          : [];

        return {
          id,
          name,
          email: String(p?.email || '').trim(),
          household: String(p?.household || p?.group || '').trim(),
          wishlistUrl: String(p?.wishlistUrl || '').trim(),
          wishlistFile: String(p?.wishlistFile || '').trim(),
          wishlistItems,
          preferences: {
            likes: String(prefs.likes || '').trim(),
            dislikes: String(prefs.dislikes || '').trim(),
            sizes: String(prefs.sizes || '').trim(),
            allergies: String(prefs.allergies || '').trim(),
            shippingAddress: String(prefs.shippingAddress || '').trim(),
            notes: String(prefs.notes || '').trim(),
          },
        };
      })
    : [];

  const rawConstraints = raw.constraints || {};
  const constraints = {
    excludeHouseholds: rawConstraints.excludeHouseholds !== false,
    noReciprocalPairs: Boolean(rawConstraints.noReciprocalPairs),
    exclusions: Array.isArray(rawConstraints.exclusions) ? rawConstraints.exclusions : [],
    priorYearAssignments: Array.isArray(rawConstraints.priorYearAssignments)
      ? rawConstraints.priorYearAssignments
      : [],
    forcedPairs: Array.isArray(rawConstraints.forcedPairs) ? rawConstraints.forcedPairs : [],
  };

  const rawAdmin = raw.admin || {};
  const admin = {
    name: String(rawAdmin.name || '').trim(),
    email: String(rawAdmin.email || '').trim(),
    participating: rawAdmin.participating !== undefined ? Boolean(rawAdmin.participating) : false,
  };

  return {
    version: 1,
    title: String(raw.title || 'Secret Santa Gift Exchange').trim(),
    exchangeDate: String(raw.exchangeDate || '').trim(),
    notes: String(raw.notes || '').trim(),
    mode,
    admin,
    budget,
    participants,
    constraints,
  };
}

/**
 * Resolve a participant reference (by id, email, or case-insensitive name).
 * @param {Array<object>} participants
 * @param {string} ref
 * @returns {object|null}
 */
export function findParticipant(participants, ref) {
  const needle = String(ref || '').trim().toLowerCase();
  if (!needle) return null;
  return (
    participants.find((p) => p.id.toLowerCase() === needle) ||
    participants.find((p) => p.email.toLowerCase() === needle) ||
    participants.find((p) => p.name.toLowerCase() === needle) ||
    null
  );
}

/**
 * Validate a normalized Secret Santa event config.
 * @param {object} config
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validateEventConfig(config) {
  const errors = [];
  const warnings = [];

  if (!config || typeof config !== 'object') {
    return { valid: false, errors: ['Event configuration must be a JSON object.'], warnings };
  }

  if (!SECRET_SANTA_MODES.includes(config.mode)) {
    errors.push(`Invalid mode "${config.mode}". Expected "blind" or "admin".`);
  }

  if (config.budget.min > config.budget.max) {
    errors.push(`Budget min (${config.budget.min}) cannot exceed budget max (${config.budget.max}).`);
  }
  if (config.budget.recommended < config.budget.min || config.budget.recommended > config.budget.max) {
    warnings.push(
      `Recommended budget (${config.budget.recommended}) is outside min..max (${config.budget.min}..${config.budget.max}).`
    );
  }

  if (!Array.isArray(config.participants) || config.participants.length < 3) {
    errors.push('At least 3 participants are required for a Secret Santa exchange.');
  }

  const seenEmails = new Set();
  for (const [idx, p] of (config.participants || []).entries()) {
    if (!p.name) {
      errors.push(`Participant #${idx + 1} is missing a name.`);
    }
    if (!p.email) {
      warnings.push(`Participant "${p.name || p.id}" has no email address (reveal link only).`);
    } else if (!isValidEmail(p.email)) {
      errors.push(`Participant "${p.name || p.id}" has an invalid email: "${p.email}".`);
    } else {
      const lower = p.email.toLowerCase();
      if (seenEmails.has(lower)) {
        warnings.push(`Duplicate email "${p.email}" shared by multiple participants.`);
      }
      seenEmails.add(lower);
    }

    if (!p.wishlistUrl && !p.wishlistFile && (!p.wishlistItems || p.wishlistItems.length === 0)) {
      warnings.push(`Participant "${p.name || p.id}" has no wishlist link, file, or inline items yet.`);
    }
  }

  if (config.mode === 'admin' && !config.admin?.email) {
    warnings.push(
      'Admin ("Head Elf") mode is enabled without an admin.email. Add admin.email so participants can send anonymous questions.'
    );
  }
  if (config.admin?.email && !isValidEmail(config.admin.email)) {
    errors.push(`Admin email "${config.admin.email}" is not a valid email address.`);
  }

  // Validate constraint references
  const checkRef = (ref, label) => {
    if (!findParticipant(config.participants, ref)) {
      errors.push(`${label} references unknown participant "${ref}".`);
    }
  };

  for (const ex of config.constraints?.exclusions || []) {
    if (Array.isArray(ex.pair) && ex.pair.length === 2) {
      checkRef(ex.pair[0], 'Exclusion pair');
      checkRef(ex.pair[1], 'Exclusion pair');
    } else if (ex.giver && ex.cannotDraw) {
      checkRef(ex.giver, 'Exclusion giver');
      if (Array.isArray(ex.cannotDraw)) {
        for (const target of ex.cannotDraw) checkRef(target, 'Exclusion cannotDraw');
      } else {
        checkRef(ex.cannotDraw, 'Exclusion cannotDraw');
      }
    } else {
      errors.push(`Malformed exclusion rule: ${JSON.stringify(ex)}`);
    }
  }

  for (const prev of config.constraints?.priorYearAssignments || []) {
    if (prev.giver && prev.receiver) {
      checkRef(prev.giver, 'Prior-year giver');
      checkRef(prev.receiver, 'Prior-year receiver');
    }
  }

  for (const forced of config.constraints?.forcedPairs || []) {
    if (forced.giver && forced.receiver) {
      checkRef(forced.giver, 'Forced pair giver');
      checkRef(forced.receiver, 'Forced pair receiver');
    }
  }

  if (config.constraints?.noReciprocalPairs && config.participants.length === 3) {
    // 3-person derangement is always a 3-cycle, so no reciprocal pairs anyway — fine.
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
