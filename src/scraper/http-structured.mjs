/**
 * Tier 1B HTTP structured data scraper.
 * Fetches HTML politely, detects 404/403/429/CAPTCHA (never bypasses),
 * parses JSON-LD (Product/Offer) and OpenGraph/meta price tags,
 * and converts non-USD currencies via DEFAULT_FX_TO_USD.
 */

import { DEFAULT_FX_TO_USD } from '../contracts.mjs';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const CAPTCHA_HTML_REGEX = /Robot or human\?|px-captcha|cf-turnstile|hcaptcha|g-recaptcha|captcha|Access Denied|Pardon Our Interruption|verify you are human|attention required|checking your browser/i;
const OOS_AVAIL_REGEX = /OutOfStock|SoldOut|Discontinued|Out of stock|Sold out|\boos\b/i;

export function convertToUsd(amount, currency = 'USD', fxRates = DEFAULT_FX_TO_USD) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return { priceUsd: null, currency: 'USD', fxNote: null };

  const code = String(currency || 'USD').trim().toUpperCase() || 'USD';
  if (code === 'USD' || code === '$') {
    return { priceUsd: Number(num.toFixed(2)), currency: 'USD', fxNote: null };
  }

  const rate = fxRates[code];
  if (typeof rate === 'number' && Number.isFinite(rate)) {
    return {
      priceUsd: Number((num * rate).toFixed(2)),
      currency: code,
      fxNote: `Converted from ${code} ${num.toFixed(2)}`,
    };
  }

  return {
    priceUsd: Number(num.toFixed(2)),
    currency: code,
    fxNote: `Currency: ${code} (no FX rate)`,
  };
}

export function extractJsonLd(html) {
  const blocks = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (Array.isArray(parsed)) blocks.push(...parsed);
      else if (Array.isArray(parsed?.['@graph'])) blocks.push(...parsed['@graph']);
      else if (parsed && typeof parsed === 'object') blocks.push(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return blocks;
}

function parseNumericPrice(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').replace(/[^0-9.]/g, '');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function extractOfferData(offers) {
  const list = Array.isArray(offers) ? offers : [offers];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    // Nested Offer inside AggregateOffer
    if (Array.isArray(o.offers) && o.offers.length) {
      const nested = extractOfferData(o.offers);
      if (nested) return nested;
    }
    const rawPrice = o.price ?? o.lowPrice ?? o.priceSpecification?.price ?? null;
    const price = parseNumericPrice(rawPrice);
    if (price !== null && price >= 0) {
      const currency = o.priceCurrency || o.priceSpecification?.priceCurrency || 'USD';
      const availability = String(o.availability || '');
      const shippingRaw = o.shippingDetails?.shippingRate?.value
        ?? (Array.isArray(o.shippingDetails) ? o.shippingDetails[0]?.shippingRate?.value : null);
      const shipping = parseNumericPrice(shippingRaw) || 0;
      return { price, currency, availability, shipping };
    }
  }
  return null;
}

export function parseJsonLdProduct(html) {
  for (const b of extractJsonLd(html)) {
    const types = Array.isArray(b['@type']) ? b['@type'] : [b['@type']];
    const isProduct = types.some(t => typeof t === 'string' && /^(Product|ProductGroup|IndividualProduct)$/i.test(t));
    if (isProduct && b.offers) {
      const offer = extractOfferData(b.offers);
      if (offer) return offer;
    }
    if (isProduct && Array.isArray(b.hasVariant)) {
      for (const variant of b.hasVariant) {
        if (variant?.offers) {
          const offer = extractOfferData(variant.offers);
          if (offer) return offer;
        }
      }
    }
    const isOffer = types.some(t => typeof t === 'string' && /^(Offer|AggregateOffer)$/i.test(t));
    if (isOffer) {
      const offer = extractOfferData(b);
      if (offer) return offer;
    }
  }
  return null;
}

function readMetaContent(html, attrName, attrValues) {
  for (const val of attrValues) {
    const escaped = val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(`<meta[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']+)["'][^>]*>`, 'i');
    const m1 = html.match(re1);
    if (m1?.[1]) return m1[1].trim();
    const re2 = new RegExp(`<meta[^>]*content=["']([^"']+)["'][^>]*${attrName}=["']${escaped}["'][^>]*>`, 'i');
    const m2 = html.match(re2);
    if (m2?.[1]) return m2[1].trim();
  }
  return null;
}

export function extractOpenGraphPrice(html) {
  const priceStr =
    readMetaContent(html, 'property', ['product:price:amount', 'og:price:amount']) ||
    readMetaContent(html, 'name', ['product:price:amount', 'og:price:amount', 'twitter:data1']) ||
    readMetaContent(html, 'itemprop', ['price']);

  const price = parseNumericPrice(priceStr);
  if (price === null || price <= 0) return null;

  const currency =
    readMetaContent(html, 'property', ['product:price:currency', 'og:price:currency']) ||
    readMetaContent(html, 'name', ['product:price:currency', 'og:price:currency']) ||
    readMetaContent(html, 'itemprop', ['priceCurrency']) ||
    'USD';

  const availability =
    readMetaContent(html, 'property', ['product:availability', 'og:availability']) ||
    readMetaContent(html, 'itemprop', ['availability']) ||
    '';

  return { price, currency, availability, shipping: 0 };
}

/**
 * Attempts to fetch a product page over plain HTTP and extract structured pricing.
 *
 * @param {string} url
 * @param {string} domain
 * @param {(domain: string, minMs: number) => Promise<void>} [politeDelayFn]
 * @returns {Promise<{
 *   status: 'ok'|'error'|'fallback',
 *   price: number|null,
 *   shipping: number,
 *   currency: string,
 *   note: string|null,
 *   httpStatus?: number,
 *   blocked?: boolean
 * }>}
 */
export async function tryScrapeHttp(url, domain, politeDelayFn) {
  const delay = typeof politeDelayFn === 'function' ? politeDelayFn : async () => {};
  await delay(domain, 650);

  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
  });

  if (res.status === 404) {
    return {
      status: 'error',
      price: null,
      shipping: 0,
      currency: 'USD',
      note: 'Listing ended / 404',
      httpStatus: 404,
    };
  }

  if (res.status === 403 || res.status === 429) {
    return {
      status: 'fallback',
      price: null,
      shipping: 0,
      currency: 'USD',
      note: null,
      httpStatus: res.status,
      blocked: true,
    };
  }

  const html = await res.text();
  if (CAPTCHA_HTML_REGEX.test(html.slice(0, 15000))) {
    return {
      status: 'fallback',
      price: null,
      shipping: 0,
      currency: 'USD',
      note: null,
      httpStatus: res.status,
      blocked: true,
    };
  }

  const parsed = parseJsonLdProduct(html) || extractOpenGraphPrice(html);
  if (parsed) {
    const { priceUsd, currency, fxNote } = convertToUsd(parsed.price, parsed.currency);
    const shippingUsd = parsed.shipping > 0
      ? (convertToUsd(parsed.shipping, parsed.currency).priceUsd || 0)
      : 0;
    const stock = OOS_AVAIL_REGEX.test(parsed.availability) ? 'Sold Out' : 'In Stock';

    const noteParts = [stock];
    if (shippingUsd > 0) noteParts.push(`+$${shippingUsd.toFixed(2)} shipping`);
    if (fxNote) noteParts.push(fxNote);

    return {
      status: 'ok',
      price: priceUsd,
      shipping: shippingUsd,
      currency,
      note: noteParts.join('; '),
      httpStatus: res.status,
    };
  }

  return {
    status: 'fallback',
    price: null,
    shipping: 0,
    currency: 'USD',
    note: null,
    httpStatus: res.status,
  };
}
