/**
 * Node.js Email Dispatch & Export Layer for Secret Santa.
 * Supports:
 *  - SMTP via nodemailer (SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM)
 *  - Resend HTTP API via native fetch (RESEND_API_KEY, SMTP_FROM)
 *  - Dry-run & local .eml / .html export (respecting Blind Mode filename/log redaction)
 */

import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';

/**
 * Inspect environment variables to determine configured email transport.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {{ provider: 'resend' | 'smtp' | 'none', from: string, configured: boolean }}
 */
export function detectEmailProvider(env = process.env) {
  const from = env.SMTP_FROM || env.EMAIL_FROM || env.SMTP_USER || "Santa's Helper <noreply@example.com>";
  if (env.RESEND_API_KEY) {
    return { provider: 'resend', from, configured: true };
  }
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    return { provider: 'smtp', from, configured: true };
  }
  return { provider: 'none', from, configured: false };
}

/**
 * Send a single rendered email message using Resend API or SMTP.
 * @param {{ to: string, subject: string, text: string, html: string, replyTo?: string }} message
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env=process.env]
 * @returns {Promise<{ provider: string, messageId: string }>}
 */
export async function sendEmailMessage(message, options = {}) {
  const env = options.env || process.env;
  if (!message.to) {
    throw new Error('Cannot send email: recipient address ("to") is empty.');
  }

  const info = detectEmailProvider(env);
  if (!info.configured) {
    throw new Error(
      'No email provider configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS (or RESEND_API_KEY) in your environment / .env file.'
    );
  }

  if (info.provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: info.from,
        to: [message.to],
        reply_to: message.replyTo || undefined,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Resend API error (${res.status}): ${errText}`);
    }
    const data = await res.json();
    return { provider: 'resend', messageId: data.id || 'resend-ok' };
  }

  // SMTP via nodemailer
  const port = Number(env.SMTP_PORT || 587);
  const secure =
    env.SMTP_SECURE !== undefined
      ? String(env.SMTP_SECURE).toLowerCase() === 'true'
      : port === 465;

  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  });

  const sent = await transporter.sendMail({
    from: info.from,
    to: message.to,
    replyTo: message.replyTo || undefined,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });

  return { provider: 'smtp', messageId: sent.messageId || 'smtp-ok' };
}

/**
 * Write rendered emails (.eml and optionally .html) to a local directory.
 * In Blind Mode, filenames ONLY include the giver's slug (never the receiver's name).
 *
 * @param {Array<{ giverId: string, giverName: string, email: { eml: string, html: string } }>} items
 * @param {string} outDir
 * @param {object} [options]
 * @param {boolean} [options.includeHtml=true]
 * @returns {string[]} Written file paths
 */
export function exportEmailsToDir(items, outDir, options = {}) {
  const includeHtml = options.includeHtml !== false;
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];

  for (const item of items) {
    const safeSlug = String(item.giverId || item.giverName || 'participant')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-');
    const emlPath = path.join(outDir, `for-${safeSlug}.eml`);
    fs.writeFileSync(emlPath, item.email.eml, 'utf8');
    written.push(emlPath);

    if (includeHtml) {
      const htmlPath = path.join(outDir, `for-${safeSlug}.html`);
      fs.writeFileSync(htmlPath, item.email.html, 'utf8');
      written.push(htmlPath);
    }
  }

  return written;
}
