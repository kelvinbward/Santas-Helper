/**
 * Tier 2 Playwright fallback scraper using headless Chrome (`channel: 'chrome'`).
 * Strictly CAPTCHA-safe: never attempts to solve, click through, or bypass bot challenges.
 * Handles eBay, Depop, and generic retail selectors (LEGO, Converse, Best Buy, Walmart, etc.).
 */

import { chromium } from 'playwright-core';

const sleep = ms => new Promise(r => setTimeout(r, ms));

const CAPTCHA_BODY_REGEX = /robot or human|verify you are human|pardon our interruption|access denied|attention required|checking your browser|captcha|px-captcha|cf-turnstile|hcaptcha|recaptcha/i;
const NOT_FOUND_TITLE_REGEX = /page not found|we looked everywhere|doesn't exist|item not found|404/i;

function parseDollar(str) {
  if (!str) return null;
  const m = String(str).match(/\$([0-9,]+(?:\.\d{2})?)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

function isEbayDomain(domain) {
  return domain === 'ebay.com' || domain.endsWith('.ebay.com');
}

function isDepopDomain(domain) {
  return domain === 'depop.com' || domain.endsWith('.depop.com');
}

/**
 * Scrapes a queue of items with headless Chrome via `playwright-core`.
 *
 * @param {Array<{ id?: string, key?: string, link: string, domain: string, item?: string }>} queue
 * @param {(domain: string, minMs: number) => Promise<void>} [politeDelayFn]
 * @param {{ onItemDone?: (item: any, result: any) => Promise<void>|void }} [opts]
 * @returns {Promise<Map<string, { status: string, price: number|null, shipping: number, currency: string, note: string }>>}
 */
export async function scrapeWithPlaywright(queue, politeDelayFn, opts = {}) {
  const out = new Map();
  if (!Array.isArray(queue) || queue.length === 0) return out;

  const delay = typeof politeDelayFn === 'function' ? politeDelayFn : async () => {};
  const onItemDone = typeof opts.onItemDone === 'function' ? opts.onItemDone : null;

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      viewport: { width: 1366, height: 900 },
      locale: 'en-US',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);

    for (const item of queue) {
      const itemKey = item.id ?? item.key ?? item.link;
      await delay(item.domain, 1200);

      let result = null;
      try {
        const resp = await page.goto(item.link, { waitUntil: 'domcontentloaded', timeout: 25000 });
        const status = resp ? resp.status() : 0;
        await sleep(1800);

        const title = await page.title().catch(() => '');
        const bodyText = await page.evaluate(() => (document.body?.innerText || '').slice(0, 12000)).catch(() => '');

        if (status === 404 || NOT_FOUND_TITLE_REGEX.test(title)) {
          result = { status: 'error', price: null, shipping: 0, currency: 'USD', note: 'Listing ended / 404' };
        } else {
          const lowerHead = (title + '\n' + bodyText.slice(0, 1500)).toLowerCase();
          if (status === 403 || status === 429 || CAPTCHA_BODY_REGEX.test(lowerHead)) {
            const note = status === 403
              ? 'Needs manual check - 403 Blocked'
              : 'Needs manual check - CAPTCHA';
            result = { status: 'blocked', price: null, shipping: 0, currency: 'USD', note };
          } else if (isEbayDomain(item.domain)) {
            const ex = await page.evaluate(() => {
              const text = document.body?.innerText || '';
              const banner = document.querySelector('.d-statusmessage, .ux-message, [data-testid="d-statusmessage"]')?.innerText || '';
              const ended = /this listing (was|has) ended|this item is out of stock|bidding has ended/i.test(banner + '\n' + text.slice(0, 2000));
              const sold = /sold|winning bid|this item has been sold/i.test(banner);
              const primaryText = document.querySelector('.x-price-primary, [data-testid="x-price-primary"]')?.innerText || '';
              const isAuction = Boolean(document.querySelector('[data-testid="x-bid-action"], #bidBtn_btn'))
                && !Boolean(document.querySelector('[data-testid="x-bin-action"], #binBtn_btn'));
              const shipText = document.querySelector('.ux-labels-values--shipping .ux-labels-values__values')?.innerText || '';
              return { ended, sold, primaryText, isAuction, shipText };
            });

            const price = parseDollar(ex.primaryText);
            const ship = parseDollar(ex.shipText) || 0;
            const parts = [];
            if (ex.ended || ex.sold) {
              parts.push(ex.sold ? 'Listing ended / Sold' : 'Listing ended');
            } else {
              parts.push(ex.isAuction ? 'Auction (current bid)' : 'In Stock (Buy It Now)');
            }
            if (ship > 0) parts.push(`+$${ship.toFixed(2)} shipping`);
            else if (/free/i.test(ex.shipText)) parts.push('Free shipping');

            if (price !== null || ex.ended || ex.sold) {
              result = {
                status: 'ok',
                price,
                shipping: ship,
                currency: 'USD',
                note: parts.join('; '),
              };
            }
          } else if (isDepopDomain(item.domain)) {
            const ex = await page.evaluate(() => {
              const text = document.body?.innerText || '';
              const sold = /\bsold\b/i.test(text.slice(0, 1500)) && !/add to bag|buy now/i.test(text.slice(0, 2000));
              const priceEls = [...document.querySelectorAll('[aria-label*="Price"], [data-testid*="price"], p, span')]
                .map(e => e.innerText?.trim())
                .filter(t => t && /^\$[0-9,]+(\.\d{2})?$/.test(t))
                .slice(0, 5);
              return { sold, priceEls };
            });

            const prices = ex.priceEls.map(parseDollar).filter(p => p !== null);
            if (prices.length) {
              let note = ex.sold ? 'Sold' : 'In Stock';
              if (prices.length > 1 && prices[1] > prices[0]) {
                note += `; Sale (reg $${prices[1].toFixed(2)})`;
              }
              result = { status: 'ok', price: prices[0], shipping: 0, currency: 'USD', note };
            }
          } else {
            const ex = await page.evaluate(() => {
              const text = document.body?.innerText || '';
              const selectors = [
                '[data-test="product-price-sale"]',
                '[data-test="product-price"]',
                '[data-testid="customer-price"]',
                '[data-testid="price-wrap"]',
                '.priceView-customer-price span',
                '.product-price--sales',
                '[data-seo-id="hero-price"]',
                '.a-price .a-offscreen',
                '[itemprop="price"]',
              ];
              let priceText = '';
              for (const sel of selectors) {
                const el = document.querySelector(sel);
                const val = el?.innerText?.trim() || el?.getAttribute?.('content') || '';
                if (val && /\d/.test(val)) {
                  priceText = val.startsWith('$') ? val : `$${val}`;
                  break;
                }
              }
              const metaPrice = document.querySelector('meta[property="product:price:amount"], meta[property="og:price:amount"]')?.getAttribute('content') || '';
              const soldOut = /sold out|out of stock|unavailable|no longer available/i.test(text.slice(0, 2500))
                && !/add to (cart|bag)/i.test(text.slice(0, 2500));
              return { priceText, metaPrice, soldOut, snippet: text.slice(0, 600) };
            });

            const price = parseDollar(ex.priceText)
              ?? (ex.metaPrice ? parseDollar(`$${ex.metaPrice}`) : null)
              ?? parseDollar(ex.snippet);

            if (price !== null) {
              result = {
                status: 'ok',
                price,
                shipping: 0,
                currency: 'USD',
                note: ex.soldOut ? 'Sold Out' : 'In Stock',
              };
            }
          }
        }

        if (!result) {
          result = {
            status: 'blocked',
            price: null,
            shipping: 0,
            currency: 'USD',
            note: 'Needs manual check - Could not parse price',
          };
        }
      } catch (err) {
        const msg = err?.message ? err.message.slice(0, 60) : 'Navigation error';
        const note = item.domain === 'bestbuy.com'
          ? 'Needs manual check - 403/Blocked (Best Buy)'
          : `Needs manual check - ${msg}`;
        result = { status: 'blocked', price: null, shipping: 0, currency: 'USD', note };
      }

      out.set(itemKey, result);
      if (onItemDone) {
        await onItemDone(item, result);
      }
    }
  } finally {
    await browser.close();
  }

  return out;
}
