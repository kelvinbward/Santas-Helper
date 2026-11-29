/**
 * Retailer trust configuration loader and note annotator.
 * Loads `retailers.json` if present, otherwise falls back to empty rules.
 */

import fs from 'node:fs';
import path from 'node:path';

const EMPTY_CONFIG = Object.freeze({
  trusted: [],
  caution: {},
  blocked: {},
});

function normalizeHost(host) {
  return String(host || '').trim().toLowerCase().replace(/^www\./, '');
}

/**
 * Loads retailer trust rules from `configPath` (defaults to `./retailers.json`).
 *
 * @param {string|null|undefined} [configPath]
 * @returns {{ trusted: string[], caution: Record<string, string>, blocked: Record<string, string> }}
 */
export function loadRetailerConfig(configPath) {
  const target = configPath ? path.resolve(configPath) : path.resolve('retailers.json');
  try {
    if (!fs.existsSync(target)) {
      return { trusted: [], caution: {}, blocked: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return { trusted: [], caution: {}, blocked: {} };
    }

    const trusted = Array.isArray(parsed.trusted)
      ? parsed.trusted.map(normalizeHost).filter(Boolean)
      : [];

    const caution = {};
    if (parsed.caution && typeof parsed.caution === 'object') {
      for (const [k, v] of Object.entries(parsed.caution)) {
        const nk = normalizeHost(k);
        if (nk && v) caution[nk] = String(v);
      }
    }

    const blocked = {};
    if (parsed.blocked && typeof parsed.blocked === 'object') {
      for (const [k, v] of Object.entries(parsed.blocked)) {
        const nk = normalizeHost(k);
        if (nk && v) blocked[nk] = String(v);
      }
    }

    return { trusted, caution, blocked };
  } catch {
    return { trusted: [], caution: {}, blocked: {} };
  }
}

function findDomainRule(domain, mapObj) {
  if (!domain || !mapObj) return null;
  if (mapObj[domain]) return mapObj[domain];
  for (const [key, val] of Object.entries(mapObj)) {
    if (domain.endsWith(`.${key}`)) return val;
  }
  return null;
}

/**
 * Returns the trust tier and optional reason for a domain.
 *
 * @param {string} domain
 * @param {{ trusted?: string[], caution?: Record<string, string>, blocked?: Record<string, string> }} [retailerConfig]
 * @returns {{ tier: 'blocked'|'caution'|'trusted'|'unknown', reason: string|null }}
 */
export function getRetailerTrust(domain, retailerConfig = EMPTY_CONFIG) {
  const host = normalizeHost(domain);
  if (!host || !retailerConfig) return { tier: 'unknown', reason: null };

  const blockedReason = findDomainRule(host, retailerConfig.blocked);
  if (blockedReason) return { tier: 'blocked', reason: blockedReason };

  const cautionReason = findDomainRule(host, retailerConfig.caution);
  if (cautionReason) return { tier: 'caution', reason: cautionReason };

  const trusted = Array.isArray(retailerConfig.trusted) ? retailerConfig.trusted : [];
  if (trusted.some(t => host === t || host.endsWith(`.${t}`))) {
    return { tier: 'trusted', reason: null };
  }

  return { tier: 'unknown', reason: null };
}

/**
 * Appends `[Caution: ...]` or `[WARNING: ...]` to `note` based on `retailerConfig`,
 * without duplicating existing tags.
 *
 * @param {string} domain
 * @param {string|null|undefined} note
 * @param {{ trusted?: string[], caution?: Record<string, string>, blocked?: Record<string, string> }} [retailerConfig]
 * @returns {string}
 */
export function annotateRetailerNote(domain, note, retailerConfig = EMPTY_CONFIG) {
  const base = String(note || '').trim();
  const { tier, reason } = getRetailerTrust(domain, retailerConfig);

  if (tier === 'blocked' && reason) {
    const tag = `[WARNING: ${reason}]`;
    if (base.includes(tag) || /\[WARNING:/i.test(base)) return base;
    return base ? `${base} ${tag}` : tag;
  }

  if (tier === 'caution' && reason) {
    const tag = `[Caution: ${reason}]`;
    if (base.includes(tag) || /\[Caution:/i.test(base)) return base;
    return base ? `${base} ${tag}` : tag;
  }

  return base;
}
