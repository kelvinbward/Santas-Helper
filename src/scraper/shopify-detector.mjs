/**
 * Dynamic Shopify product scraper with zero hardcoded domain lists.
 * Detects Shopify stores via product JSON/JS endpoints and Shopify response headers,
 * caching per-domain detection results in memory for the duration of a run.
 */

import { DEFAULT_FX_TO_USD } from '../contracts.mjs';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/javascript, */*; q=0.01',
};

/** @type {Map<string, boolean>} */
export const shopifyDomainCache = new Map();

export function clearShopifyDomainCache() {
  shopifyDomainCache.clear();
}

function hasShopifyHeaders(headers) {
  if (!headers || typeof headers.get !== 'function') return false;
  if (headers.get('x-shopify-stage')) return true;
  if (headers.get('x-shopid')) return true;
  if (headers.get('x-sorting-hat-shopid')) return true;
  if (headers.get('x-shardid') && headers.get('x-dc')) return true;
  const poweredBy = headers.get('powered-by') || headers.get('x-powered-by') || '';
  if (/shopify/i.test(poweredBy)) return true;
  return false;
}

function isJsonResponse(headers) {
  const ct = (headers?.get?.('content-type') || '').toLowerCase();
  return ct.includes('application/json') || ct.includes('text/javascript') || ct.includes('application/javascript');
}

function normalizeCurrencyPrice(amount, currency) {
  const code = String(currency || 'USD').toUpperCase();
  if (code === 'USD') {
    return { priceUsd: Number(amount.toFixed(2)), currency: 'USD', fxNote: null };
  }
  const rate = DEFAULT_FX_TO_USD[code];
  if (rate) {
    return {
      priceUsd: Number((amount * rate).toFixed(2)),
      currency: code,
      fxNote: `Converted from ${code} ${amount.toFixed(2)}`,
    };
  }
  return { priceUsd: Number(amount.toFixed(2)), currency: code, fxNote: `Currency: ${code}` };
}

/**
 * Attempts to scrape a URL as a Shopify product via `<base_url>.json` and `<base_url>.js`.
 *
 * @param {string} url
 * @param {string} domain
 * @param {(domain: string, minMs: number) => Promise<void>} [politeDelayFn]
 * @returns {Promise<{
 *   isShopify: boolean,
 *   status?: 'ok'|'error',
 *   price?: number|null,
 *   compareAt?: number|null,
 *   available?: boolean|null,
 *   shipping?: number,
 *   currency?: string,
 *   note?: string|null
 * }>}
 */
export async function tryScrapeShopify(url, domain, politeDelayFn) {
  const normDomain = String(domain || '').toLowerCase().replace(/^www\./, '');
  if (normDomain && shopifyDomainCache.get(normDomain) === false) {
    return { isShopify: false };
  }

  let u;
  try {
    u = new URL(url);
  } catch {
    return { isShopify: false };
  }

  const variantId = u.searchParams.get('variant');
  const cleanPath = u.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '') {
    return { isShopify: false };
  }

  const baseUrl = `${u.origin}${cleanPath}`;
  const delay = typeof politeDelayFn === 'function' ? politeDelayFn : async () => {};

  let price = null;
  let compareAt = null;
  let available = null;
  let currency = 'USD';
  let confirmedShopify = shopifyDomainCache.get(normDomain) === true;

  try {
    await delay(normDomain || u.hostname, 450);
    const resJson = await fetch(`${baseUrl}.json`, {
      headers: DEFAULT_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });

    if (hasShopifyHeaders(resJson.headers)) {
      confirmedShopify = true;
      if (normDomain) shopifyDomainCache.set(normDomain, true);
    }

    if (resJson.status === 404) {
      if (confirmedShopify) {
        return {
          isShopify: true,
          status: 'error',
          price: null,
          compareAt: null,
          available: false,
          shipping: 0,
          currency: 'USD',
          note: 'Listing ended / 404',
        };
      }
      if (normDomain) shopifyDomainCache.set(normDomain, false);
      return { isShopify: false };
    }

    if (resJson.status === 403 || resJson.status === 429) {
      // Rate-limited or WAF-blocked; do not cache domain as non-Shopify
      return { isShopify: false };
    }

    if (resJson.ok && isJsonResponse(resJson.headers)) {
      const data = await resJson.json().catch(() => null);
      if (data?.product?.variants?.length) {
        confirmedShopify = true;
        if (normDomain) shopifyDomainCache.set(normDomain, true);

        const variants = data.product.variants;
        const v = (variantId && variants.find(x => String(x.id) === String(variantId))) || variants[0];
        const parsedPrice = parseFloat(v.price);
        if (Number.isFinite(parsedPrice)) price = parsedPrice;
        if (v.compare_at_price) {
          const parsedCompare = parseFloat(v.compare_at_price);
          if (Number.isFinite(parsedCompare) && parsedCompare > 0) compareAt = parsedCompare;
        }
        if (typeof v.available === 'boolean') available = v.available;
        if (v.price_currency) currency = String(v.price_currency).toUpperCase();
      } else if (!confirmedShopify) {
        // Valid JSON but not Shopify product schema
        if (normDomain) shopifyDomainCache.set(normDomain, false);
        return { isShopify: false };
      }
    } else if (!confirmedShopify) {
      // Non-JSON response without Shopify headers (e.g. HTML page)
      if (normDomain) shopifyDomainCache.set(normDomain, false);
      return { isShopify: false };
    }

    // Fetch .js endpoint to fill in `available` (often absent in .json) or `price`
    if (confirmedShopify && (available === null || price === null)) {
      await delay(normDomain || u.hostname, 450);
      const resJs = await fetch(`${baseUrl}.js`, {
        headers: DEFAULT_HEADERS,
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });

      if (resJs.ok) {
        const dataJs = await resJs.json().catch(() => null);
        if (dataJs?.variants?.length) {
          const variants = dataJs.variants;
          const v = (variantId && variants.find(x => String(x.id) === String(variantId))) || variants[0];
          if (price === null && typeof v.price === 'number') price = v.price / 100;
          if (compareAt === null && typeof v.compare_at_price === 'number' && v.compare_at_price > 0) {
            compareAt = v.compare_at_price / 100;
          }
          if (typeof v.available === 'boolean') available = v.available;
          if (dataJs.currency) currency = String(dataJs.currency).toUpperCase();
        }
      }
    }
  } catch {
    return { isShopify: false };
  }

  if (confirmedShopify && price !== null && Number.isFinite(price)) {
    const { priceUsd, currency: normCurrency, fxNote } = normalizeCurrencyPrice(price, currency);
    const compareAtUsd = compareAt && Number.isFinite(compareAt)
      ? normalizeCurrencyPrice(compareAt, currency).priceUsd
      : null;

    const noteParts = [
      available === true ? 'In Stock' : available === false ? 'Sold Out' : 'Availability unknown',
    ];
    if (compareAtUsd && compareAtUsd > priceUsd) {
      noteParts.push(`Sale (reg $${compareAtUsd.toFixed(2)})`);
    }
    if (fxNote) {
      noteParts.push(fxNote);
    }

    return {
      isShopify: true,
      status: 'ok',
      price: priceUsd,
      compareAt: compareAtUsd,
      available,
      shipping: 0,
      currency: normCurrency,
      note: noteParts.join('; '),
    };
  }

  return { isShopify: false };
}
