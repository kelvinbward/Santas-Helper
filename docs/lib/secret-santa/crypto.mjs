/**
 * Cross-platform Web Crypto (AES-256-GCM + PBKDF2-SHA256) for Secret Santa.
 * Works identically in Node.js 20+ and modern browsers (GitHub Pages).
 *
 * Used for:
 *  1. Sealing/opening encrypted Secret Santa ledgers (`secret-santa.ledger.json`)
 *     - In Blind Mode, each participant's assignment is sealed individually so the
 *       CLI can re-send a lost email without printing plaintext pairings.
 *     - In Admin Mode, the Head Elf can decrypt the full manifest with their passphrase.
 *  2. Creating/decoding self-contained `#reveal=...` URL tokens for zero-backend
 *     GitHub Pages assignment reveals (with optional per-participant PIN/passphrase).
 */

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const PBKDF2_ITERATIONS = 100000;
const PUBLIC_REVEAL_PEPPER = 'santas-helper-secret-santa-reveal-v1';

/**
 * Encode Uint8Array to base64url string (safe in URLs and JSON).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function toBase64Url(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Decode base64url string to Uint8Array.
 * @param {string} b64url
 * @returns {Uint8Array}
 */
export function fromBase64Url(b64url) {
  const padded = String(b64url || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(String(b64url || '').length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Generate a human-readable random code (e.g. "K7M2-9P4X") for reveal PINs or blind ledger keys.
 * @param {number} [groups=2]
 * @param {number} [groupLen=4]
 * @returns {string}
 */
export function generateAccessCode(groups = 2, groupLen = 4) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const total = groups * groupLen;
  const rand = new Uint8Array(total);
  globalThis.crypto.getRandomValues(rand);
  let raw = '';
  for (let i = 0; i < total; i++) {
    raw += alphabet[rand[i] % alphabet.length];
  }
  const parts = [];
  for (let i = 0; i < total; i += groupLen) {
    parts.push(raw.slice(i, i + groupLen));
  }
  return parts.join('-');
}

/**
 * Derive an AES-256-GCM CryptoKey from a passphrase and salt.
 * @param {string} passphrase
 * @param {Uint8Array} salt
 * @returns {Promise<CryptoKey>}
 */
async function deriveAesKey(passphrase, salt) {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(String(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypt any JSON-serializable payload with AES-256-GCM.
 * @param {any} payload
 * @param {string} passphrase
 * @returns {Promise<{ v: 1, alg: 'AES-256-GCM', salt: string, iv: string, ct: string }>}
 */
export async function encryptJson(payload, passphrase) {
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const key = await deriveAesKey(passphrase, salt);
  const plaintext = TEXT_ENCODER.encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  );

  return {
    v: 1,
    alg: 'AES-256-GCM',
    salt: toBase64Url(salt),
    iv: toBase64Url(iv),
    ct: toBase64Url(ciphertext),
  };
}

/**
 * Decrypt an envelope created by `encryptJson`.
 * @param {{ salt: string, iv: string, ct: string }} envelope
 * @param {string} passphrase
 * @returns {Promise<any>}
 */
export async function decryptJson(envelope, passphrase) {
  if (!envelope || !envelope.salt || !envelope.iv || !envelope.ct) {
    throw new Error('Invalid encrypted payload envelope.');
  }
  const salt = fromBase64Url(envelope.salt);
  const iv = fromBase64Url(envelope.iv);
  const ct = fromBase64Url(envelope.ct);
  const key = await deriveAesKey(passphrase, salt);

  try {
    const plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return JSON.parse(TEXT_DECODER.decode(plainBuf));
  } catch {
    throw new Error('Decryption failed: invalid passphrase or corrupted payload.');
  }
}

/**
 * Create a URL-safe `#reveal=...` token for a single participant's assignment.
 * If `pin` is empty/omitted, the token is still obfuscated/tamper-evident with a built-in key
 * so casual URL glancing doesn't leak the recipient name, and opens immediately on click.
 * If `pin` is provided, the participant must enter that code on the reveal page to unlock it.
 *
 * @param {object} assignmentPayload
 * @param {string} [pin='']
 * @returns {Promise<string>}
 */
export async function createRevealToken(assignmentPayload, pin = '') {
  const normalizedPin = String(pin || '').trim();
  const keyInput = normalizedPin ? `${PUBLIC_REVEAL_PEPPER}:${normalizedPin}` : PUBLIC_REVEAL_PEPPER;
  const envelope = await encryptJson(assignmentPayload, keyInput);
  const wrapper = {
    ...envelope,
    p: normalizedPin ? 1 : 0, // 1 = PIN required, 0 = instant open
  };
  return toBase64Url(TEXT_ENCODER.encode(JSON.stringify(wrapper)));
}

/**
 * Inspect whether a reveal token requires a user PIN without decrypting it.
 * @param {string} token
 * @returns {{ requiresPin: boolean, envelope: object }}
 */
export function inspectRevealToken(token) {
  try {
    const raw = TEXT_DECODER.decode(fromBase64Url(String(token || '').trim()));
    const envelope = JSON.parse(raw);
    return {
      requiresPin: Boolean(envelope.p),
      envelope,
    };
  } catch {
    throw new Error('Invalid or malformed Secret Santa reveal link.');
  }
}

/**
 * Decode a `#reveal=...` token back into the participant's assignment payload.
 * @param {string} token
 * @param {string} [pin='']
 * @returns {Promise<object>}
 */
export async function decodeRevealToken(token, pin = '') {
  const { requiresPin, envelope } = inspectRevealToken(token);
  const normalizedPin = String(pin || '').trim();
  if (requiresPin && !normalizedPin) {
    throw new Error('PIN_REQUIRED');
  }
  const keyInput = requiresPin ? `${PUBLIC_REVEAL_PEPPER}:${normalizedPin}` : PUBLIC_REVEAL_PEPPER;
  return decryptJson(envelope, keyInput);
}

/**
 * Seal an entire Secret Santa draw into a portable encrypted ledger JSON object.
 *
 * - Stores unencrypted event metadata (title, date, mode, budget, admin contact, participant directory)
 *   so tooling can inspect who is in the event without revealing pairings.
 * - Stores each giver's assignment individually encrypted in `sealedEntries[]` so Blind Mode
 *   can re-send a single participant's email without printing or exposing any pairings.
 * - In `admin` mode, also stores `adminManifest` (encrypted with `passphrase`) so the Head Elf
 *   can unlock the full assignment table and relay anonymous Q&A.
 *
 * @param {object} config Normalized event config
 * @param {Array<{ giverId: string, receiverId: string, giver: object, receiver: object }>} assignments
 * @param {object} [options]
 * @param {string} [options.passphrase] Passphrase protecting the ledger (auto-generated if omitted)
 * @param {Record<string, string>} [options.revealLinks] Optional map of giverId -> revealUrl
 * @returns {Promise<{ ledger: object, passphrase: string }>}
 */
export async function sealLedger(config, assignments, options = {}) {
  const passphrase = String(options.passphrase || '').trim() || generateAccessCode(4, 4);
  const revealLinks = options.revealLinks || {};
  const createdAt = new Date().toISOString();

  const sealedEntries = [];
  for (const a of assignments) {
    const payload = {
      giverId: a.giverId,
      receiverId: a.receiverId,
      giver: a.giver,
      receiver: a.receiver,
      revealUrl: revealLinks[a.giverId] || '',
    };
    const sealed = await encryptJson(payload, passphrase);
    sealedEntries.push({
      giverId: a.giverId,
      giverName: a.giver.name,
      giverEmail: a.giver.email,
      sentAt: null,
      sealed,
    });
  }

  let adminManifest = null;
  if (config.mode === 'admin') {
    adminManifest = await encryptJson(
      {
        createdAt,
        assignments: assignments.map((a) => ({
          giverId: a.giverId,
          giverName: a.giver.name,
          giverEmail: a.giver.email,
          receiverId: a.receiverId,
          receiverName: a.receiver.name,
          receiverEmail: a.receiver.email,
          revealUrl: revealLinks[a.giverId] || '',
        })),
        relayLog: [],
      },
      passphrase
    );
  }

  const ledger = {
    version: 1,
    createdAt,
    mode: config.mode,
    event: {
      title: config.title,
      exchangeDate: config.exchangeDate,
      notes: config.notes,
      admin: config.admin,
      budget: config.budget,
      participants: config.participants,
    },
    sealedEntries,
    adminManifest,
  };

  return { ledger, passphrase };
}

/**
 * Decrypt a single giver's assignment entry from a sealed ledger (works in both Blind and Admin modes).
 * @param {object} ledger
 * @param {string} giverRef id, email, or name
 * @param {string} passphrase
 * @returns {Promise<object>}
 */
export async function openLedgerEntry(ledger, giverRef, passphrase) {
  const needle = String(giverRef || '').trim().toLowerCase();
  const entry = (ledger?.sealedEntries || []).find(
    (e) =>
      e.giverId.toLowerCase() === needle ||
      (e.giverEmail && e.giverEmail.toLowerCase() === needle) ||
      (e.giverName && e.giverName.toLowerCase() === needle)
  );
  if (!entry) {
    throw new Error(`Participant "${giverRef}" not found in ledger.`);
  }
  return decryptJson(entry.sealed, passphrase);
}

/**
 * Decrypt the Admin ("Head Elf") manifest from a sealed ledger.
 * Refuses to open if the ledger was created in Blind Mode.
 * @param {object} ledger
 * @param {string} passphrase
 * @returns {Promise<object>}
 */
export async function openAdminManifest(ledger, passphrase) {
  if (!ledger || ledger.mode !== 'admin' || !ledger.adminManifest) {
    throw new Error(
      'This ledger was created in Blind Mode and does not contain an Admin manifest.'
    );
  }
  return decryptJson(ledger.adminManifest, passphrase);
}
