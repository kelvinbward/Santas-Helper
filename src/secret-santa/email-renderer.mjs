/**
 * Secret Santa Email Renderer (HTML, plain text, RFC 5322 .eml, and mailto: links).
 * Pure zero-dependency ESM — safe for both Node.js CLI and browser (GitHub Pages).
 */

import { suggestGiftsForRecipient } from './budget.mjs';

/**
 * Escape HTML special characters.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Format a currency value cleanly.
 * @param {number} amount
 * @param {string} [currency='USD']
 * @returns {string}
 */
export function formatMoney(amount, currency = 'USD') {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return '';
  const sym = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : `${currency} `;
  return `${sym}${Number(amount).toFixed(2)}`;
}

/**
 * Build an RFC 5322 `.eml` file string with multipart/alternative (plain + HTML).
 * @param {{ from: string, to: string, replyTo?: string, subject: string, text: string, html: string }} msg
 * @returns {string}
 */
export function buildEmlDocument(msg) {
  const boundary = `----=_Part_SantasHelper_${Date.now().toString(36)}`;
  const sanitizeHeader = (v) => String(v || '').replace(/[\r\n]+/g, ' ').trim();
  const headers = [
    `From: ${sanitizeHeader(msg.from || "Santa's Helper <noreply@example.com>")}`,
    `To: ${sanitizeHeader(msg.to)}`,
    ...(msg.replyTo ? [`Reply-To: ${sanitizeHeader(msg.replyTo)}`] : []),
    `Subject: ${sanitizeHeader(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];

  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    msg.text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    msg.html,
    '',
    `--${boundary}--`,
    '',
  ];

  return `${headers.join('\r\n')}\r\n\r\n${body.join('\r\n')}`;
}

/**
 * Render a participant's Secret Santa assignment email (subject, text, html, eml, mailto).
 *
 * @param {object} params
 * @param {object} params.event Event config (title, exchangeDate, notes, mode, admin, budget)
 * @param {object} params.giver Participant giving the gift
 * @param {object} params.receiver Participant receiving the gift
 * @param {string} [params.revealUrl] Optional encrypted reveal link
 * @param {string} [params.from] Sender header for .eml
 * @returns {{ subject: string, to: string, replyTo: string, text: string, html: string, eml: string, mailtoUrl: string }}
 */
export function renderAssignmentEmail({ event, giver, receiver, revealUrl = '', from = '' }) {
  const budget = event.budget || { currency: 'USD', min: 35, recommended: 50, max: 60 };
  const currency = budget.currency || 'USD';
  const subject = `${event.title || 'Secret Santa'} — Your Secret Santa Assignment`;
  const prefs = receiver.preferences || {};
  const wishlistItems = Array.isArray(receiver.wishlistItems) ? receiver.wishlistItems : [];
  const suggestion = suggestGiftsForRecipient(wishlistItems, budget);

  const hasAdminRelay = event.mode === 'admin' && event.admin?.email;
  const adminLabel = event.admin?.name || 'the Head Elf';
  const replyTo = hasAdminRelay ? event.admin.email : '';

  // Plain-text version
  const textLines = [
    `Hi ${giver.name},`,
    '',
    `Welcome to ${event.title || 'Secret Santa'}!`,
    event.exchangeDate ? `Exchange Date: ${event.exchangeDate}` : null,
    '',
    `You are the Secret Santa for: ${receiver.name}`,
    '',
    '--- BUDGET GUIDELINES ---',
    `Range: ${formatMoney(budget.min, currency)} – ${formatMoney(budget.max, currency)} (Recommended: ${formatMoney(budget.recommended, currency)})`,
    `Shipping: ${budget.includeShipping ? 'Included in budget cap' : 'Excluded from budget cap'}`,
    budget.guidelines ? `Guidelines: ${budget.guidelines}` : null,
    '',
  ].filter((l) => l !== null);

  if (receiver.wishlistUrl || wishlistItems.length > 0) {
    textLines.push(`--- ${receiver.name.toUpperCase()}'S WISHLIST ---`);
    if (receiver.wishlistUrl) {
      textLines.push(`Wishlist Link: ${receiver.wishlistUrl}`);
    }
    for (const w of wishlistItems) {
      const priceTag = w.price !== null ? ` (${formatMoney(w.price, currency)})` : '';
      const prioTag = w.priority && w.priority !== 'Unranked' ? ` [Priority ${w.priority}]` : '';
      const linkTag = w.link ? ` — ${w.link}` : '';
      const noteTag = w.notes ? ` (${w.notes})` : '';
      textLines.push(`  • ${w.item}${priceTag}${prioTag}${noteTag}${linkTag}`);
    }
    if (suggestion.items.length > 0) {
      textLines.push(
        `Budget-Fit Idea: ${suggestion.items.map((i) => i.item).join(' + ')} (Total: ${formatMoney(suggestion.total, currency)})`
      );
    }
    textLines.push('');
  }

  const prefEntries = [
    ['Likes', prefs.likes],
    ['Dislikes', prefs.dislikes],
    ['Sizes', prefs.sizes],
    ['Allergies', prefs.allergies],
    ['Shipping Address', prefs.shippingAddress],
    ['Notes', prefs.notes],
  ].filter(([, v]) => Boolean(v));

  if (prefEntries.length > 0) {
    textLines.push('--- PREFERENCES & DETAILS ---');
    for (const [label, val] of prefEntries) {
      textLines.push(`${label}: ${val}`);
    }
    textLines.push('');
  }

  if (hasAdminRelay) {
    textLines.push('--- NEED TO ASK AN ANONYMOUS QUESTION? ---');
    textLines.push(
      `Reply to this email or message ${adminLabel} (${event.admin.email}). They act as our trusted Head Elf and will pass your question to ${receiver.name} without revealing your identity.`
    );
    textLines.push('');
  } else {
    textLines.push('This draw was run in Blind Mode — nobody (not even the organizer) knows who drew whom. Keep it a secret!');
    textLines.push('');
  }

  if (revealUrl) {
    textLines.push(`View online anytime: ${revealUrl}`);
    textLines.push('');
  }

  if (event.notes) {
    textLines.push(`Event Notes: ${event.notes}`);
    textLines.push('');
  }

  textLines.push("Happy gifting! — Santa's Helper");
  const text = textLines.join('\n');

  // HTML version
  const wishlistHtml =
    receiver.wishlistUrl || wishlistItems.length > 0
      ? `
      <div style="margin:20px 0;padding:16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
        <h3 style="margin:0 0 10px;color:#0f172a;font-size:15px;">${escapeHtml(receiver.name)}'s Wishlist</h3>
        ${
          receiver.wishlistUrl
            ? `<p style="margin:0 0 10px;"><a href="${escapeHtml(receiver.wishlistUrl)}" style="color:#0d9488;font-weight:600;">Open Full Wishlist &rarr;</a></p>`
            : ''
        }
        ${
          wishlistItems.length > 0
            ? `<ul style="margin:0;padding-left:20px;color:#334155;font-size:14px;line-height:1.6;">
                ${wishlistItems
                  .map((w) => {
                    const nameHtml = w.link
                      ? `<a href="${escapeHtml(w.link)}" style="color:#0f766e;font-weight:600;">${escapeHtml(w.item)}</a>`
                      : `<strong>${escapeHtml(w.item)}</strong>`;
                    const priceHtml =
                      w.price !== null
                        ? ` <span style="color:#475569;">(${escapeHtml(formatMoney(w.price, currency))})</span>`
                        : '';
                    const noteHtml = w.notes ? ` &mdash; <em>${escapeHtml(w.notes)}</em>` : '';
                    return `<li>${nameHtml}${priceHtml}${noteHtml}</li>`;
                  })
                  .join('')}
              </ul>`
            : ''
        }
        ${
          suggestion.items.length > 0
            ? `<p style="margin:12px 0 0;padding-top:10px;border-top:1px dashed #cbd5e1;font-size:13px;color:#0f766e;">
                <strong>Budget-Fit Suggestion:</strong> ${escapeHtml(suggestion.items.map((i) => i.item).join(' + '))} (${escapeHtml(formatMoney(suggestion.total, currency))})
              </p>`
            : ''
        }
      </div>`
      : '';

  const prefsHtml =
    prefEntries.length > 0
      ? `
      <div style="margin:20px 0;padding:16px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;">
        <h3 style="margin:0 0 8px;color:#92400e;font-size:15px;">Preferences &amp; Details</h3>
        <table style="width:100%;border-collapse:collapse;font-size:14px;color:#451a03;">
          ${prefEntries
            .map(
              ([label, val]) =>
                `<tr><td style="padding:4px 8px 4px 0;font-weight:600;vertical-align:top;width:130px;">${escapeHtml(label)}:</td><td style="padding:4px 0;">${escapeHtml(val)}</td></tr>`
            )
            .join('')}
        </table>
      </div>`
      : '';

  const relayHtml = hasAdminRelay
    ? `
      <div style="margin:20px 0;padding:14px 16px;background:#f0fdfa;border:1px solid #99f6e4;border-radius:10px;font-size:13px;color:#115e59;">
        <strong>Need to ask an anonymous question?</strong><br>
        Reply to this email or write to <strong>${escapeHtml(adminLabel)}</strong> (<a href="mailto:${escapeHtml(event.admin.email)}?subject=${encodeURIComponent(`Anonymous Question for ${event.title}`)}" style="color:#0f766e;">${escapeHtml(event.admin.email)}</a>). They will pass your question to ${escapeHtml(receiver.name)} without revealing your identity.
      </div>`
    : `
      <p style="margin:20px 0;font-size:13px;color:#64748b;">
        <em>Blind Mode:</em> Nobody (not even the organizer) can see who drew whom. Keep your assignment a secret!
      </p>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:linear-gradient(135deg,#0f766e,#115e59);color:#ffffff;padding:24px;">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;">Santa's Helper &middot; Secret Santa</p>
      <h1 style="margin:0;font-size:22px;">${escapeHtml(event.title || 'Secret Santa')}</h1>
      ${event.exchangeDate ? `<p style="margin:6px 0 0;font-size:14px;opacity:0.9;">Exchange Date: ${escapeHtml(event.exchangeDate)}</p>` : ''}
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 14px;font-size:15px;">Hi <strong>${escapeHtml(giver.name)}</strong>,</p>
      <div style="padding:18px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;text-align:center;">
        <p style="margin:0 0 6px;font-size:13px;color:#166534;text-transform:uppercase;letter-spacing:0.06em;">You are the Secret Santa for</p>
        <p style="margin:0;font-size:26px;font-weight:700;color:#14532d;">${escapeHtml(receiver.name)}</p>
      </div>

      <div style="margin:20px 0;padding:14px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-size:14px;">
        <strong>Budget Guidelines:</strong>
        ${escapeHtml(formatMoney(budget.min, currency))} &ndash; ${escapeHtml(formatMoney(budget.max, currency))}
        (Recommended: <strong>${escapeHtml(formatMoney(budget.recommended, currency))}</strong>)
        &middot; Shipping ${budget.includeShipping ? 'included' : 'excluded'}
        ${budget.guidelines ? `<p style="margin:8px 0 0;color:#475569;font-size:13px;">${escapeHtml(budget.guidelines)}</p>` : ''}
      </div>

      ${wishlistHtml}
      ${prefsHtml}
      ${relayHtml}

      ${
        revealUrl
          ? `<p style="margin:18px 0;text-align:center;"><a href="${escapeHtml(revealUrl)}" style="display:inline-block;padding:10px 18px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">Open Interactive Reveal Card</a></p>`
          : ''
      }
      ${event.notes ? `<p style="margin:16px 0 0;font-size:13px;color:#475569;"><strong>Event Notes:</strong> ${escapeHtml(event.notes)}</p>` : ''}
    </div>
    <div style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;text-align:center;">
      Sent with Santa's Helper &mdash; Keep your assignment a secret!
    </div>
  </div>
</body>
</html>`;

  const eml = buildEmlDocument({
    from: from || (event.admin?.email ? `${event.admin.name || "Santa's Helper"} <${event.admin.email}>` : "Santa's Helper <noreply@example.com>"),
    to: giver.email ? `${giver.name} <${giver.email}>` : giver.name,
    replyTo,
    subject,
    text,
    html,
  });

  // Compact mailto link (safe URL length, prefers revealUrl when available)
  const mailtoBody = revealUrl
    ? `Hi ${giver.name},\n\nYour Secret Santa assignment for ${event.title} is ready!\n\nOpen your private reveal card here:\n${revealUrl}\n\nBudget: ${formatMoney(budget.min, currency)} – ${formatMoney(budget.max, currency)} (Recommended: ${formatMoney(budget.recommended, currency)}).\n${hasAdminRelay ? `Need to ask an anonymous question? Reply to ${event.admin.email}.\n` : ''}\nHappy gifting!`
    : text;

  const mailtoUrl = `mailto:${encodeURIComponent(giver.email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(mailtoBody)}`;

  return {
    subject,
    to: giver.email || '',
    replyTo,
    text,
    html,
    eml,
    mailtoUrl,
  };
}

/**
 * Render an Anonymous Q&A Relay email for Trusted Admin ("Head Elf") mode.
 *
 * @param {object} params
 * @param {'question'|'answer'} params.direction
 *   - 'question': Admin forwards Giver's anonymous question to Receiver (NEVER includes Giver's name/email).
 *   - 'answer':   Admin forwards Receiver's reply back to Giver.
 * @param {object} params.event
 * @param {object} params.target Recipient of this relay email (Receiver for 'question', Giver for 'answer')
 * @param {string} [params.receiverName] Receiver's name (only used when direction === 'answer')
 * @param {string} params.message The question or answer text
 * @param {string} [params.from]
 */
export function renderAnonymousRelayEmail({ direction, event, target, receiverName = '', message, from = '' }) {
  const isQuestion = direction === 'question';
  const adminName = event.admin?.name || 'Head Elf';
  const adminEmail = event.admin?.email || '';
  const subject = isQuestion
    ? `[${event.title}] Anonymous Question from your Secret Santa`
    : `[${event.title}] Reply from ${receiverName || 'your recipient'} (via Head Elf)`;

  const intro = isQuestion
    ? `Your Secret Santa sent you an anonymous question via ${adminName}:`
    : `${receiverName || 'Your Secret Santa recipient'} replied to your anonymous question via ${adminName}:`;

  const outro = isQuestion
    ? `Reply directly to this email (${adminEmail || adminName}) and your answer will be forwarded back to your Secret Santa while keeping their identity a secret!`
    : `Have another question? Reply to ${adminEmail || adminName} and it will be relayed anonymously.`;

  const text = [
    `Hi ${target.name},`,
    '',
    intro,
    '',
    `> ${String(message || '').trim().replace(/\n/g, '\n> ')}`,
    '',
    outro,
    '',
    `— ${adminName} (Trusted Head Elf)`,
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;border:1px solid #e2e8f0;overflow:hidden;">
    <div style="background:#0f766e;color:#ffffff;padding:18px 22px;">
      <h2 style="margin:0;font-size:18px;">${escapeHtml(subject)}</h2>
    </div>
    <div style="padding:22px;font-size:15px;line-height:1.5;">
      <p style="margin:0 0 12px;">Hi <strong>${escapeHtml(target.name)}</strong>,</p>
      <p style="margin:0 0 14px;">${escapeHtml(intro)}</p>
      <blockquote style="margin:0 0 16px;padding:12px 16px;background:#f8fafc;border-left:4px solid #0f766e;color:#1e293b;white-space:pre-wrap;">${escapeHtml(message)}</blockquote>
      <p style="margin:0;font-size:13px;color:#475569;">${escapeHtml(outro)}</p>
    </div>
  </div>
</body>
</html>`;

  const eml = buildEmlDocument({
    from: from || (adminEmail ? `${adminName} <${adminEmail}>` : `${adminName} <noreply@example.com>`),
    to: target.email ? `${target.name} <${target.email}>` : target.name,
    replyTo: adminEmail,
    subject,
    text,
    html,
  });

  const mailtoUrl = `mailto:${encodeURIComponent(target.email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

  return { subject, to: target.email || '', replyTo: adminEmail, text, html, eml, mailtoUrl };
}
