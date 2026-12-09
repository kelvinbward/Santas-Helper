/**
 * Barrel exports for the Secret Santa engine.
 */

export {
  SECRET_SANTA_MODES,
  BUDGET_PRESETS,
  DEFAULT_BUDGET,
  slugifyParticipantId,
  isValidEmail,
  normalizeWishlistItem,
  normalizeEventConfig,
  findParticipant,
  validateEventConfig,
} from './schema.mjs';

export {
  shuffleArray,
  buildConstraintGraph,
  solveSecretSanta,
} from './matcher.mjs';

export {
  analyzeBudgetAndWishlists,
  suggestGiftsForRecipient,
} from './budget.mjs';

export {
  toBase64Url,
  fromBase64Url,
  generateAccessCode,
  encryptJson,
  decryptJson,
  createRevealToken,
  inspectRevealToken,
  decodeRevealToken,
  sealLedger,
  openLedgerEntry,
  openAdminManifest,
} from './crypto.mjs';

export {
  escapeHtml,
  formatMoney,
  buildEmlDocument,
  renderAssignmentEmail,
  renderAnonymousRelayEmail,
} from './email-renderer.mjs';

export {
  detectEmailProvider,
  sendEmailMessage,
  exportEmailsToDir,
} from './mailer.mjs';
