import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  normalizeEventConfig,
  validateEventConfig,
  solveSecretSanta,
  analyzeBudgetAndWishlists,
  suggestGiftsForRecipient,
  createRevealToken,
  inspectRevealToken,
  decodeRevealToken,
  sealLedger,
  openLedgerEntry,
  openAdminManifest,
  renderAssignmentEmail,
  renderAnonymousRelayEmail,
  exportEmailsToDir,
} from '../src/secret-santa/index.mjs';
import { startSecretSantaServer } from '../src/secret-santa/local-server.mjs';

const TEMPLATE_PATH = path.resolve('templates/secret-santa.example.json');
const CLI_PATH = path.resolve('bin/santas-helper.mjs');

function loadSampleConfig(overrides = {}) {
  const raw = JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf8'));
  return normalizeEventConfig({ ...raw, ...overrides });
}

describe('secret-santa: schema & validation', () => {
  it('validates the bundled secret-santa.example.json cleanly', () => {
    const cfg = loadSampleConfig();
    const res = validateEventConfig(cfg);
    assert.equal(res.valid, true, `Unexpected errors: ${res.errors.join(', ')}`);
    assert.equal(cfg.participants.length, 6);
  });

  it('catches invalid emails, inverted budgets, and unknown exclusion references', () => {
    const cfg = normalizeEventConfig({
      mode: 'blind',
      budget: { min: 100, max: 50, recommended: 75 },
      participants: [
        { id: 'a', name: 'A', email: 'not-an-email' },
        { id: 'b', name: 'B', email: 'b@example.com' },
      ],
      constraints: {
        exclusions: [{ pair: ['a', 'ghost'] }],
      },
    });
    const res = validateEventConfig(cfg);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => /cannot exceed/i.test(e)));
    assert.ok(res.errors.some((e) => /At least 3 participants/i.test(e)));
    assert.ok(res.errors.some((e) => /invalid email/i.test(e)));
    assert.ok(res.errors.some((e) => /unknown participant "ghost"/i.test(e)));
  });
});

describe('secret-santa: constraint-satisfaction matcher', () => {
  it('enforces derangement, households, prior-year exclusions, and noReciprocalPairs', () => {
    const cfg = loadSampleConfig();
    for (let trial = 0; trial < 20; trial++) {
      const res = solveSecretSanta(cfg);
      assert.equal(res.ok, true, res.error);
      assert.equal(res.assignments.length, cfg.participants.length);

      const receivers = new Set();
      const map = new Map();
      for (const a of res.assignments) {
        assert.notEqual(a.giverId, a.receiverId, 'Must not draw self');
        assert.ok(!receivers.has(a.receiverId), 'Each receiver must be drawn once');
        receivers.add(a.receiverId);
        map.set(a.giverId, a.receiverId);

        // Household check
        if (a.giver.household && a.receiver.household) {
          assert.notEqual(
            a.giver.household.toLowerCase(),
            a.receiver.household.toLowerCase(),
            'Must not draw same household'
          );
        }
      }

      // Prior-year exclusions from template
      assert.notEqual(map.get('alice'), 'maya');
      assert.notEqual(map.get('noah'), 'elena');

      // No 2-cycles (noReciprocalPairs: true)
      for (const [g, r] of map.entries()) {
        assert.notEqual(map.get(r), g, `Reciprocal pair detected: ${g} <-> ${r}`);
      }
    }
  });

  it('respects forcedPairs while keeping the rest valid', () => {
    const cfg = loadSampleConfig();
    cfg.constraints.forcedPairs = [{ giver: 'alice', receiver: 'noah' }];
    const res = solveSecretSanta(cfg);
    assert.equal(res.ok, true, res.error);
    const alice = res.assignments.find((a) => a.giverId === 'alice');
    assert.equal(alice.receiverId, 'noah');
  });

  it('detects unsatisfiable household constraints cleanly', () => {
    const cfg = normalizeEventConfig({
      participants: [
        { id: 'a', name: 'A', email: 'a@example.com', household: 'BigHouse' },
        { id: 'b', name: 'B', email: 'b@example.com', household: 'BigHouse' },
        { id: 'c', name: 'C', email: 'c@example.com', household: 'BigHouse' },
        { id: 'd', name: 'D', email: 'd@example.com', household: 'SmallHouse' },
      ],
      constraints: { excludeHouseholds: true },
    });
    const res = solveSecretSanta(cfg);
    assert.equal(res.ok, false);
    assert.ok(res.error);
    assert.ok(res.diagnostics.length > 0);
  });
});

describe('secret-santa: budget guidelines & wishlist readiness', () => {
  it('computes wishlist-based budget recommendations and flags over-budget wishlists', () => {
    const cfg = loadSampleConfig();
    cfg.budget.max = 20; // deliberately tight to trigger over-budget flags
    const analysis = analyzeBudgetAndWishlists(cfg);
    assert.ok(analysis.suggestedBudget);
    assert.ok(analysis.suggestedBudget.recommended >= 20);
    assert.ok(analysis.participantReadiness.some((r) => r.status === 'over-budget'));
  });

  it('suggests prioritized gift ideas within max budget', () => {
    const suggestion = suggestGiftsForRecipient(
      [
        { item: 'Expensive Watch', price: 150, priority: 1 },
        { item: 'Coffee Mug', price: 32, priority: 1 },
        { item: 'Notebook', price: 18, priority: 2 },
        { item: 'Candle', price: 15, priority: 3 },
      ],
      { max: 55, recommended: 50 }
    );
    assert.deepEqual(
      suggestion.items.map((i) => i.item),
      ['Coffee Mug', 'Notebook']
    );
    assert.equal(suggestion.total, 50);
    assert.equal(suggestion.remaining, 5);
  });
});

describe('secret-santa: Web Crypto reveal tokens & sealed ledgers', () => {
  it('roundtrips instant and PIN-protected #reveal= tokens and rejects wrong PINs', async () => {
    const payload = { giver: { name: 'Alice' }, receiver: { name: 'Noah' } };

    const instantToken = await createRevealToken(payload);
    assert.equal(inspectRevealToken(instantToken).requiresPin, false);
    const decodedInstant = await decodeRevealToken(instantToken);
    assert.equal(decodedInstant.receiver.name, 'Noah');

    const pinToken = await createRevealToken(payload, 'K7M2-9P4X');
    assert.equal(inspectRevealToken(pinToken).requiresPin, true);
    await assert.rejects(() => decodeRevealToken(pinToken), /PIN_REQUIRED/);
    await assert.rejects(() => decodeRevealToken(pinToken, 'WRONG-PIN'), /Decryption failed/);

    const decodedPin = await decodeRevealToken(pinToken, 'K7M2-9P4X');
    assert.equal(decodedPin.receiver.name, 'Noah');
  });

  it('enforces Blind Mode vs Admin Mode boundaries in sealed ledgers', async () => {
    const blindCfg = loadSampleConfig({ mode: 'blind' });
    const blindSolved = solveSecretSanta(blindCfg);
    const { ledger: blindLedger, passphrase: blindPass } = await sealLedger(blindCfg, blindSolved.assignments);

    // Blind ledger allows single-participant resend decryption...
    const aliceEntry = await openLedgerEntry(blindLedger, 'alice@example.com', blindPass);
    assert.equal(aliceEntry.giverId, 'alice');
    assert.ok(aliceEntry.receiverId);

    // ...but REFUSES admin manifest access!
    assert.equal(blindLedger.adminManifest, null);
    await assert.rejects(() => openAdminManifest(blindLedger, blindPass), /Blind Mode/);

    // Admin ledger allows Head Elf manifest decryption with correct passphrase
    const adminCfg = loadSampleConfig({ mode: 'admin' });
    const adminSolved = solveSecretSanta(adminCfg);
    const { ledger: adminLedger, passphrase: adminPass } = await sealLedger(adminCfg, adminSolved.assignments);
    const manifest = await openAdminManifest(adminLedger, adminPass);
    assert.equal(manifest.assignments.length, 6);
    await assert.rejects(() => openAdminManifest(adminLedger, 'wrong-pass'), /Decryption failed/);
  });
});

describe('secret-santa: email rendering, anonymous relay & Blind Mode export safety', () => {
  it('renders assignment email & anonymous Q&A relay without leaking giver identity', () => {
    const cfg = loadSampleConfig({ mode: 'admin' });
    const giver = cfg.participants[0]; // Alice Chen
    const receiver = cfg.participants[5]; // Noah Kim

    const assignEmail = renderAssignmentEmail({
      event: cfg,
      giver,
      receiver,
      revealUrl: 'https://example.github.io/santas-helper/secret-santa.html#reveal=abc',
    });
    assert.ok(assignEmail.html.includes('Noah Kim'));
    assert.ok(assignEmail.eml.includes('MIME-Version: 1.0'));
    assert.ok(assignEmail.mailtoUrl.startsWith('mailto:'));

    const qRelay = renderAnonymousRelayEmail({
      direction: 'question',
      event: cfg,
      target: receiver,
      message: 'Do you prefer dark roast or light roast beans?',
    });
    assert.equal(qRelay.to, receiver.email);
    assert.ok(qRelay.text.includes('Do you prefer dark roast or light roast beans?'));
    // Critical privacy check: giver name & email MUST NOT appear in the relayed question!
    assert.ok(!qRelay.text.includes(giver.name));
    assert.ok(!qRelay.text.includes(giver.email));
    assert.ok(!qRelay.html.includes(giver.name));

    // Export filename must only reference giverId, never receiver
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-eml-'));
    try {
      const written = exportEmailsToDir([{ giverId: giver.id, giverName: giver.name, email: assignEmail }], tmpDir);
      assert.equal(written.length, 2);
      for (const filePath of written) {
        const base = path.basename(filePath).toLowerCase();
        assert.ok(base.includes('alice'));
        assert.ok(!base.includes('noah'));
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('secret-santa: optional local server & CLI end-to-end', () => {
  it('serves static UI and persists config & encrypted ledger in local mode', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-srv-'));
    const started = await startSecretSantaServer({ port: 0, host: '127.0.0.1', dataDir: tmpData });
    try {
      const base = `http://127.0.0.1:${started.port}`;

      const healthRes = await fetch(`${base}/api/secret-santa/health`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.localMode, true);
      assert.equal(health.persistence, true);

      const pageRes = await fetch(`${base}/secret-santa.html`);
      assert.equal(pageRes.status, 200);
      const html = await pageRes.text();
      assert.ok(html.includes('Secret Santa'));

      const saveRes = await fetch(`${base}/api/secret-santa/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { title: 'Docker Test Exchange' } }),
      });
      assert.equal(saveRes.status, 200);

      const loadRes = await fetch(`${base}/api/secret-santa/config`);
      const loaded = await loadRes.json();
      assert.equal(loaded.config.title, 'Docker Test Exchange');
    } finally {
      started.server.close();
      fs.rmSync(tmpData, { recursive: true, force: true });
    }
  });

  it('runs CLI validate, blind draw, resend, and admin relay cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-cli-'));
    try {
      const validateOut = execFileSync(process.execPath, [CLI_PATH, 'secret-santa', 'validate', TEMPLATE_PATH], {
        encoding: 'utf8',
      });
      assert.ok(validateOut.includes('Validation passed!'));

      const blindLedger = path.join(tmpDir, 'blind.ledger.json');
      const blindEmlDir = path.join(tmpDir, 'blind-eml');
      const blindDrawOut = execFileSync(
        process.execPath,
        [
          CLI_PATH,
          'secret-santa',
          'draw',
          TEMPLATE_PATH,
          '--mode',
          'blind',
          '--passphrase',
          'test-secret-123',
          '--ledger',
          blindLedger,
          '--dry-run',
          '--export-eml',
          blindEmlDir,
        ],
        { encoding: 'utf8' }
      );
      assert.ok(blindDrawOut.includes('[blind mode] Pairings are hidden'));
      assert.ok(fs.existsSync(blindLedger));
      assert.ok(fs.existsSync(path.join(blindEmlDir, 'for-alice.eml')));

      const resendOut = execFileSync(
        process.execPath,
        [
          CLI_PATH,
          'secret-santa',
          'resend',
          blindLedger,
          '--to',
          'alice@example.com',
          '--passphrase',
          'test-secret-123',
          '--dry-run',
        ],
        { encoding: 'utf8' }
      );
      assert.ok(resendOut.includes('Ready to re-send assignment email to Alice Chen'));

      // Admin draw + anonymous relay dry-run
      const adminLedger = path.join(tmpDir, 'admin.ledger.json');
      execFileSync(
        process.execPath,
        [
          CLI_PATH,
          'secret-santa',
          'draw',
          TEMPLATE_PATH,
          '--mode',
          'admin',
          '--passphrase',
          'head-elf-key',
          '--ledger',
          adminLedger,
          '--dry-run',
        ],
        { encoding: 'utf8' }
      );

      const relayOut = execFileSync(
        process.execPath,
        [
          CLI_PATH,
          'secret-santa',
          'admin',
          adminLedger,
          '--passphrase',
          'head-elf-key',
          '--relay-question',
          '--from',
          'Alice Chen',
          '--message',
          'Favorite mug color?',
          '--dry-run',
        ],
        { encoding: 'utf8' }
      );
      assert.ok(relayOut.includes('Favorite mug color?'));
      assert.ok(!relayOut.includes('Alice Chen'), 'Anonymous question output must not reveal giver name');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
