/**
 * CLI Subcommand Dispatcher for `santas-helper secret-santa <subcommand>`.
 *
 * Subcommands:
 *   init       Scaffold starter secret-santa.config.json
 *   validate   Validate config, constraint feasibility, and wishlist-vs-budget fit
 *   draw       Run Secret Santa draw, seal encrypted ledger, and send/export emails
 *   resend     Re-send one participant's assignment from a sealed ledger (works in Blind Mode)
 *   admin      Trusted Admin ("Head Elf") dashboard & anonymous Q&A relay
 *   serve      Start optional local-only persistence & email web server (for local/Docker use)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadSpreadsheet } from '../io/index.mjs';
import {
  normalizeEventConfig,
  validateEventConfig,
  findParticipant,
  solveSecretSanta,
  analyzeBudgetAndWishlists,
  createRevealToken,
  sealLedger,
  openLedgerEntry,
  openAdminManifest,
  renderAssignmentEmail,
  renderAnonymousRelayEmail,
  detectEmailProvider,
  sendEmailMessage,
  exportEmailsToDir,
} from './index.mjs';
import { startSecretSantaServer } from './local-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');

export function printSecretSantaHelp() {
  console.log(`Usage: santas-helper secret-santa <subcommand> [arguments] [options]

Subcommands:
  init       Scaffold starter secret-santa.config.json
  validate   Validate participants, constraints, and wishlist-vs-budget fit
  draw       Run Secret Santa draw, save encrypted ledger, and send or export emails
  resend     Re-send one participant's email from a sealed ledger (safe in Blind Mode)
  admin      Trusted Admin ("Head Elf") dashboard & anonymous Q&A email relay
  serve      Start optional local-only persistence & SMTP web server (for local/Docker)

Common Options:
  --mode <blind|admin>        Override event anonymity mode
  --ledger <file>             Ledger JSON path (default: secret-santa.ledger.json)
  --passphrase <secret>       Ledger encryption passphrase (or use --passphrase-env)
  --passphrase-env <VAR>      Read passphrase from env var (default: SECRET_SANTA_PASSPHRASE)
  --send                      Send live emails via SMTP (SMTP_*) or Resend (RESEND_API_KEY)
  --dry-run                   Simulate draw/send without dispatching live emails
  --export-eml <dir>          Write .eml and .html email files to <dir>
  --reveal-base-url <url>     Base URL for encrypted #reveal= links (e.g. your GitHub Pages URL)

Examples:
  santas-helper secret-santa init
  santas-helper secret-santa validate secret-santa.config.json
  santas-helper secret-santa draw secret-santa.config.json --mode blind --dry-run --export-eml secret-santa-out
  santas-helper secret-santa resend secret-santa.ledger.json --to alice@example.com --send
  santas-helper secret-santa admin secret-santa.ledger.json --relay-question --from Alice --message "What shoe size?" --dry-run
  santas-helper secret-santa serve --port 8787 --data-dir secret-santa-data`);
}

function parseSimpleArgs(argv, booleanFlags = new Set()) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        if (booleanFlags.has(key)) {
          flags[key] = true;
        } else {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith('-')) {
            flags[key] = true;
          } else {
            flags[key] = next;
            i++;
          }
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function resolvePassphrase(flags) {
  if (typeof flags.passphrase === 'string' && flags.passphrase.trim()) {
    return flags.passphrase.trim();
  }
  const envVar = typeof flags['passphrase-env'] === 'string'
    ? flags['passphrase-env']
    : 'SECRET_SANTA_PASSPHRASE';
  return (process.env[envVar] || '').trim();
}

/**
 * Load a Secret Santa JSON config and enrich any participants that reference
 * a local `wishlistFile` (.csv/.tsv/.xlsx) using the existing spreadsheet loader.
 */
async function loadAndEnrichConfig(configPath, modeOverride) {
  const absPath = path.resolve(configPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Config file not found: ${absPath}`);
  }
  const raw = JSON.parse(fs.readFileSync(absPath, 'utf8'));
  if (modeOverride) raw.mode = modeOverride;
  const config = normalizeEventConfig(raw);
  const baseDir = path.dirname(absPath);

  for (const p of config.participants) {
    if (p.wishlistFile) {
      const wlPath = path.resolve(baseDir, p.wishlistFile);
      if (fs.existsSync(wlPath)) {
        const loaded = await loadSpreadsheet(wlPath);
        const imported = loaded.items.map((it) => ({
          item: it.item,
          price: it.livePrice ?? it.estPrice ?? null,
          link: it.link || '',
          priority: it.priority ?? 'Unranked',
          notes: it.notes || '',
        }));
        p.wishlistItems = [...p.wishlistItems, ...imported];
      }
    }
  }

  return config;
}

async function subInit(argv) {
  const { flags } = parseSimpleArgs(argv, new Set(['force', 'help', 'h']));
  if (flags.help || flags.h) {
    printSecretSantaHelp();
    return;
  }
  const targetDir = path.resolve(flags.dir || '.');
  fs.mkdirSync(targetDir, { recursive: true });
  const src = path.join(TEMPLATES_DIR, 'secret-santa.example.json');
  const dest = path.join(targetDir, 'secret-santa.config.json');

  if (fs.existsSync(dest) && !flags.force) {
    console.log(`Skipped (exists): ${dest}  (use --force to overwrite)`);
    return;
  }
  fs.copyFileSync(src, dest);
  console.log(`Created ${dest}`);
  console.log('Edit participants, constraints, budget guidelines, and mode ("blind" or "admin"), then run:');
  console.log('  santas-helper secret-santa validate secret-santa.config.json');
}

async function subValidate(argv) {
  const { positionals, flags } = parseSimpleArgs(argv, new Set(['help', 'h']));
  if (flags.help || flags.h) {
    printSecretSantaHelp();
    return;
  }
  const configPath = positionals[0] || flags.config || 'secret-santa.config.json';
  const config = await loadAndEnrichConfig(configPath, flags.mode);
  const validation = validateEventConfig(config);
  const budgetAnalysis = analyzeBudgetAndWishlists(config);
  const testSolve = validation.valid ? solveSecretSanta(config) : { ok: false, error: 'Skipped due to config errors.' };

  console.log(`Event: ${config.title}`);
  console.log(`Mode: ${config.mode === 'admin' ? 'Trusted Admin ("Head Elf")' : 'Blind (Anonymous)'}`);
  console.log(`Participants: ${config.participants.length}`);
  console.log(
    `Budget: ${config.budget.currency} ${config.budget.min}–${config.budget.max} (Recommended: ${config.budget.recommended})`
  );

  if (budgetAnalysis.suggestedBudget) {
    const sb = budgetAnalysis.suggestedBudget;
    console.log(
      `Wishlist-Based Suggestion: ${config.budget.currency} ${sb.min}–${sb.max} (Recommended: ${sb.recommended}) — ${sb.reason}`
    );
  }

  console.log('\nWishlist Readiness:');
  for (const r of budgetAnalysis.participantReadiness) {
    const icon = r.status === 'ready' ? '[OK]' : r.status === 'link-only' ? '[LINK]' : '[WARN]';
    console.log(`  ${icon} ${r.name}: ${r.message}`);
  }

  if (validation.warnings.length > 0) {
    console.log('\nWarnings:');
    for (const w of validation.warnings) console.log(`  - ${w}`);
  }

  if (!validation.valid) {
    console.error('\nValidation Errors:');
    for (const e of validation.errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  if (!testSolve.ok) {
    console.error(`\nConstraint Feasibility Failed: ${testSolve.error}`);
    for (const d of testSolve.diagnostics || []) console.error(`  - ${d}`);
    process.exit(1);
  }

  console.log('\nValidation passed! Constraints are satisfiable.');
}

async function subDraw(argv) {
  const { positionals, flags } = parseSimpleArgs(argv, new Set(['send', 'dry-run', 'help', 'h']));
  if (flags.help || flags.h) {
    printSecretSantaHelp();
    return;
  }
  const configPath = positionals[0] || flags.config || 'secret-santa.config.json';
  const config = await loadAndEnrichConfig(configPath, flags.mode);
  const validation = validateEventConfig(config);
  if (!validation.valid) {
    for (const e of validation.errors) console.error(`Error: ${e}`);
    process.exit(1);
  }

  const solved = solveSecretSanta(config);
  if (!solved.ok) {
    console.error(`Draw failed: ${solved.error}`);
    process.exit(1);
  }

  const revealBaseUrl = typeof flags['reveal-base-url'] === 'string' ? flags['reveal-base-url'].trim() : '';
  const revealLinks = {};

  if (revealBaseUrl) {
    const cleanBase = revealBaseUrl.split('#')[0];
    for (const a of solved.assignments) {
      const token = await createRevealToken({
        event: {
          title: config.title,
          exchangeDate: config.exchangeDate,
          notes: config.notes,
          mode: config.mode,
          admin: config.admin,
          budget: config.budget,
        },
        giver: { name: a.giver.name },
        receiver: a.receiver,
      });
      revealLinks[a.giverId] = `${cleanBase}#reveal=${token}`;
    }
  }

  const providedPassphrase = resolvePassphrase(flags);
  const { ledger, passphrase } = await sealLedger(config, solved.assignments, {
    passphrase: providedPassphrase,
    revealLinks,
  });

  const mailInfo = detectEmailProvider();
  const renderedItems = solved.assignments.map((a) => ({
    giverId: a.giverId,
    giverName: a.giver.name,
    giverEmail: a.giver.email,
    email: renderAssignmentEmail({
      event: config,
      giver: a.giver,
      receiver: a.receiver,
      revealUrl: revealLinks[a.giverId] || '',
      from: mailInfo.from,
    }),
  }));

  if (flags['export-eml']) {
    const outDir = path.resolve(String(flags['export-eml']));
    const written = exportEmailsToDir(renderedItems, outDir, { includeHtml: true });
    console.log(`Exported ${written.length} email file(s) to ${outDir}`);
  }

  if (flags.send && !flags['dry-run']) {
    for (let i = 0; i < renderedItems.length; i++) {
      const item = renderedItems[i];
      if (!item.giverEmail) {
        console.warn(`Skipped sending to ${item.giverName}: no email address configured.`);
        continue;
      }
      await sendEmailMessage(item.email);
      ledger.sealedEntries[i].sentAt = new Date().toISOString();
      // NEVER log receiver name — safe for both Blind and Admin modes!
      console.log(`Sent assignment email to ${item.giverName} <${item.giverEmail}>`);
    }
  } else if (flags['dry-run']) {
    console.log(`[dry-run] Prepared ${renderedItems.length} assignment email(s) without sending.`);
    if (config.mode === 'blind') {
      console.log('[blind mode] Pairings are hidden from terminal output.');
    }
  }

  const ledgerPath = path.resolve(flags.ledger || 'secret-santa.ledger.json');
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf8');

  console.log(`\nSaved encrypted ledger -> ${ledgerPath}`);
  console.log(`Mode: ${config.mode}`);
  if (!providedPassphrase) {
    console.log(`Ledger Passphrase (save this securely for resends/admin access): ${passphrase}`);
  }
}

async function subResend(argv) {
  const { positionals, flags } = parseSimpleArgs(argv, new Set(['send', 'dry-run', 'help', 'h']));
  if (flags.help || flags.h) {
    printSecretSantaHelp();
    return;
  }
  const ledgerPath = path.resolve(positionals[0] || flags.ledger || 'secret-santa.ledger.json');
  if (!fs.existsSync(ledgerPath)) {
    throw new Error(`Ledger file not found: ${ledgerPath}`);
  }
  const toRef = flags.to;
  if (!toRef) {
    throw new Error('Missing --to <nameOrEmail> for resend.');
  }
  const passphrase = resolvePassphrase(flags);
  if (!passphrase) {
    throw new Error('Missing passphrase. Pass --passphrase <secret> or set SECRET_SANTA_PASSPHRASE.');
  }

  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const entry = await openLedgerEntry(ledger, toRef, passphrase);
  const mailInfo = detectEmailProvider();
  const email = renderAssignmentEmail({
    event: ledger.event,
    giver: entry.giver,
    receiver: entry.receiver,
    revealUrl: entry.revealUrl || '',
    from: mailInfo.from,
  });

  if (flags['export-eml']) {
    const outDir = path.resolve(String(flags['export-eml']));
    exportEmailsToDir([{ giverId: entry.giverId, giverName: entry.giver.name, email }], outDir);
    console.log(`Exported resend email for ${entry.giver.name} to ${outDir}`);
  }

  if (flags.send && !flags['dry-run']) {
    await sendEmailMessage(email);
    console.log(`Re-sent assignment email to ${entry.giver.name} <${entry.giver.email}>`);
  } else {
    console.log(`[dry-run] Ready to re-send assignment email to ${entry.giver.name} <${entry.giver.email || 'no-email'}>`);
  }
}

async function subAdmin(argv) {
  const { positionals, flags } = parseSimpleArgs(
    argv,
    new Set(['relay-question', 'relay-answer', 'send', 'dry-run', 'help', 'h'])
  );
  if (flags.help || flags.h) {
    printSecretSantaHelp();
    return;
  }
  const ledgerPath = path.resolve(positionals[0] || flags.ledger || 'secret-santa.ledger.json');
  if (!fs.existsSync(ledgerPath)) {
    throw new Error(`Ledger file not found: ${ledgerPath}`);
  }
  const passphrase = resolvePassphrase(flags);
  if (!passphrase) {
    throw new Error('Missing passphrase. Pass --passphrase <secret> or set SECRET_SANTA_PASSPHRASE.');
  }

  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const manifest = await openAdminManifest(ledger, passphrase);
  const participants = ledger.event.participants || [];

  // Anonymous Q&A Relay mode
  if (flags['relay-question'] || flags['relay-answer']) {
    const fromRef = flags.from;
    const message = flags.message;
    if (!fromRef || !message) {
      throw new Error('Relay requires --from <nameOrEmail> and --message "<text>".');
    }

    const sender = findParticipant(participants, fromRef);
    if (!sender) {
      throw new Error(`Participant "${fromRef}" not found in event.`);
    }

    const isQuestion = Boolean(flags['relay-question']);
    let target;
    let receiverName = '';

    if (isQuestion) {
      // Sender is the Giver; find who they drew (the Receiver)
      const pair = manifest.assignments.find((a) => a.giverId === sender.id);
      if (!pair) throw new Error(`No assignment found for giver "${sender.name}".`);
      target = findParticipant(participants, pair.receiverId);
    } else {
      // Sender is the Receiver; find who drew them (the Giver)
      const pair = manifest.assignments.find((a) => a.receiverId === sender.id);
      if (!pair) throw new Error(`No Secret Santa found for receiver "${sender.name}".`);
      target = findParticipant(participants, pair.giverId);
      receiverName = sender.name;
    }

    const mailInfo = detectEmailProvider();
    const relayEmail = renderAnonymousRelayEmail({
      direction: isQuestion ? 'question' : 'answer',
      event: ledger.event,
      target,
      receiverName,
      message,
      from: mailInfo.from,
    });

    if (flags['export-eml']) {
      const outDir = path.resolve(String(flags['export-eml']));
      exportEmailsToDir(
        [{ giverId: `relay-${isQuestion ? 'q' : 'a'}-${target.id}`, giverName: target.name, email: relayEmail }],
        outDir
      );
      console.log(`Exported anonymous relay email to ${outDir}`);
    }

    if (flags.send && !flags['dry-run']) {
      await sendEmailMessage(relayEmail);
      console.log(`Sent anonymous ${isQuestion ? 'question' : 'answer'} to ${target.name} <${target.email}>`);
    } else {
      console.log(`[dry-run] Anonymous ${isQuestion ? 'Question' : 'Answer'} -> ${target.name} <${target.email || 'no-email'}>`);
      console.log(`Subject: ${relayEmail.subject}\n`);
      console.log(relayEmail.text);
    }
    return;
  }

  // Default: print Trusted Admin ("Head Elf") Dashboard
  console.log(`=== Trusted Admin ("Head Elf") Dashboard: ${ledger.event.title} ===`);
  console.log(`Created: ${ledger.createdAt}`);
  console.log(`Exchange Date: ${ledger.event.exchangeDate || 'TBD'}`);
  console.log('\nAssignments (CONFIDENTIAL — Admin Only):');
  for (const a of manifest.assignments) {
    console.log(`  ${a.giverName} (${a.giverEmail || 'no-email'})  --->  ${a.receiverName}`);
  }
}

async function subServe(argv) {
  const { flags } = parseSimpleArgs(argv, new Set(['help', 'h']));
  if (flags.help || flags.h) {
    printSecretSantaHelp();
    return;
  }
  const port = Number(flags.port || process.env.PORT || 8787);
  const host = String(flags.host || process.env.HOST || '127.0.0.1');
  const dataDir = path.resolve(flags['data-dir'] || process.env.SECRET_SANTA_DATA_DIR || 'secret-santa-data');
  const mail = detectEmailProvider();

  const started = await startSecretSantaServer({ port, host, dataDir });
  console.log(`Santa's Helper Local Secret Santa Server running at ${started.url}`);
  console.log(`Local persistence directory: ${dataDir}`);
  console.log(`Email provider: ${mail.configured ? mail.provider : 'none (set SMTP_* or RESEND_API_KEY in .env to enable live email)'}`);
  console.log('Press Ctrl+C to stop.');
}

export async function cmdSecretSanta(argv) {
  const [sub, ...rest] = argv;
  if (!sub || sub === '--help' || sub === '-h') {
    printSecretSantaHelp();
    return;
  }

  switch (sub) {
    case 'init':
      await subInit(rest);
      break;
    case 'validate':
      await subValidate(rest);
      break;
    case 'draw':
      await subDraw(rest);
      break;
    case 'resend':
      await subResend(rest);
      break;
    case 'admin':
      await subAdmin(rest);
      break;
    case 'serve':
      await subServe(rest);
      break;
    default:
      console.error(`Unknown secret-santa subcommand: "${sub}"\n`);
      printSecretSantaHelp();
      process.exit(1);
  }
}
