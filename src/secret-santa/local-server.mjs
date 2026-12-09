/**
 * Optional Local-Only HTTP Server for Secret Santa (CLI & Local Docker Container).
 *
 * NOT used on GitHub Pages (GitHub Pages serves /docs statically with zero persistence).
 * When run locally or inside Docker (`santas-helper secret-santa serve`), this server:
 *   1. Serves the static /docs Web UI on http://127.0.0.1:<port> (or 0.0.0.0 in Docker)
 *   2. Persists encrypted ledgers & configs to a local data directory / Docker volume
 *   3. Dispatches live SMTP / Resend emails using local environment variables
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { detectEmailProvider, sendEmailMessage, exportEmailsToDir } from './mailer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DOCS_DIR = path.resolve(__dirname, '../../docs');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 5 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request payload too large.');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

/**
 * Create the local Secret Santa HTTP server.
 * @param {object} [options]
 * @param {string} [options.docsDir]
 * @param {string} [options.dataDir]
 * @param {NodeJS.ProcessEnv} [options.env]
 */
export function createSecretSantaServer(options = {}) {
  const docsDir = path.resolve(options.docsDir || DEFAULT_DOCS_DIR);
  const dataDir = path.resolve(options.dataDir || 'secret-santa-data');
  const env = options.env || process.env;

  fs.mkdirSync(dataDir, { recursive: true });
  const ledgerPath = path.join(dataDir, 'secret-santa.ledger.json');
  const configPath = path.join(dataDir, 'secret-santa.config.json');

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = decodeURIComponent(url.pathname);

      // --- Local API endpoints ---
      if (pathname === '/api/secret-santa/health' && req.method === 'GET') {
        const mail = detectEmailProvider(env);
        return sendJson(res, 200, {
          ok: true,
          localMode: true,
          persistence: true,
          dataDir,
          hasSavedLedger: fs.existsSync(ledgerPath),
          hasSavedConfig: fs.existsSync(configPath),
          emailProvider: mail.provider,
          emailConfigured: mail.configured,
        });
      }

      if (pathname === '/api/secret-santa/config' && req.method === 'GET') {
        if (!fs.existsSync(configPath)) {
          return sendJson(res, 404, { ok: false, error: 'No saved config found in local data directory.' });
        }
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        return sendJson(res, 200, { ok: true, config });
      }

      if (pathname === '/api/secret-santa/config' && req.method === 'POST') {
        const body = await readJsonBody(req);
        fs.writeFileSync(configPath, JSON.stringify(body.config || body, null, 2), 'utf8');
        return sendJson(res, 200, { ok: true, path: configPath });
      }

      if (pathname === '/api/secret-santa/ledger' && req.method === 'GET') {
        if (!fs.existsSync(ledgerPath)) {
          return sendJson(res, 404, { ok: false, error: 'No saved ledger found in local data directory.' });
        }
        const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
        return sendJson(res, 200, { ok: true, ledger });
      }

      if (pathname === '/api/secret-santa/ledger' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ledger = body.ledger || body;
        fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf8');
        return sendJson(res, 200, { ok: true, path: ledgerPath });
      }

      if (pathname === '/api/secret-santa/send' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const messages = Array.isArray(body.messages) ? body.messages : [body];
        const results = [];
        for (const msg of messages) {
          const sent = await sendEmailMessage(msg, { env });
          results.push({ to: msg.to, ...sent });
        }
        return sendJson(res, 200, { ok: true, sentCount: results.length, results });
      }

      if (pathname === '/api/secret-santa/export-eml' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const outDir = path.join(dataDir, 'out');
        const written = exportEmailsToDir(body.items || [], outDir, { includeHtml: true });
        return sendJson(res, 200, { ok: true, outDir, count: written.length });
      }

      // --- Static files from /docs ---
      const relPath = pathname === '/' ? '/secret-santa.html' : pathname;
      const safePath = path.resolve(docsDir, `.${relPath}`);
      if (!safePath.startsWith(docsDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        const ext = path.extname(safePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });
}

/**
 * Start the local Secret Santa server and return a handle.
 * @param {object} [options]
 * @param {number} [options.port=8787]
 * @param {string} [options.host='127.0.0.1']
 * @param {string} [options.docsDir]
 * @param {string} [options.dataDir]
 */
export function startSecretSantaServer(options = {}) {
  const port = Number(options.port ?? 8787);
  const host = options.host || '127.0.0.1';
  const server = createSecretSantaServer(options);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, host, port: actualPort, url: `http://${host}:${actualPort}/secret-santa.html` });
    });
  });
}
