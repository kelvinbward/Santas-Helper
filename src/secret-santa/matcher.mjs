/**
 * Constraint-Satisfaction Secret Santa Matcher.
 * Pure zero-dependency ESM using Web Crypto CSPRNG (works in Node 20+ and browsers).
 */

import { findParticipant } from './schema.mjs';

/**
 * Cryptographically strong random float in [0, 1).
 * @returns {number}
 */
function secureRandom() {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}

/**
 * Fisher-Yates shuffle returning a new array.
 * @template T
 * @param {T[]} arr
 * @param {() => number} [rng]
 * @returns {T[]}
 */
export function shuffleArray(arr, rng = secureRandom) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Build directed forbidden-receiver sets for each participant id.
 * @param {object} config Normalized Secret Santa config
 * @returns {{ forbidden: Map<string, Set<string>>, forced: Map<string, string>, diagnostics: string[] }}
 */
export function buildConstraintGraph(config) {
  const participants = config.participants || [];
  const constraints = config.constraints || {};
  const forbidden = new Map();
  const forced = new Map();
  const diagnostics = [];

  for (const p of participants) {
    // Self-exclusion is always enforced.
    forbidden.set(p.id, new Set([p.id]));
  }

  // 1. Household / couple auto-exclusions
  if (constraints.excludeHouseholds !== false) {
    const byHousehold = new Map();
    for (const p of participants) {
      if (!p.household) continue;
      const key = p.household.toLowerCase();
      if (!byHousehold.has(key)) byHousehold.set(key, []);
      byHousehold.get(key).push(p);
    }
    for (const [, members] of byHousehold.entries()) {
      if (members.length < 2) continue;
      if (members.length > participants.length - members.length && participants.length > 0) {
        diagnostics.push(
          `Household "${members[0].household}" has ${members.length} of ${participants.length} participants — may be impossible to satisfy excludeHouseholds.`
        );
      }
      for (const a of members) {
        for (const b of members) {
          if (a.id !== b.id) forbidden.get(a.id).add(b.id);
        }
      }
    }
  }

  // 2. Explicit exclusions (mutual pair or directed giver -> cannotDraw)
  for (const ex of constraints.exclusions || []) {
    if (Array.isArray(ex.pair) && ex.pair.length === 2) {
      const a = findParticipant(participants, ex.pair[0]);
      const b = findParticipant(participants, ex.pair[1]);
      if (a && b && a.id !== b.id) {
        forbidden.get(a.id).add(b.id);
        forbidden.get(b.id).add(a.id);
      }
    } else if (ex.giver && ex.cannotDraw) {
      const g = findParticipant(participants, ex.giver);
      const targets = Array.isArray(ex.cannotDraw) ? ex.cannotDraw : [ex.cannotDraw];
      if (g) {
        for (const tRef of targets) {
          const t = findParticipant(participants, tRef);
          if (t) forbidden.get(g.id).add(t.id);
        }
      }
    }
  }

  // 3. Prior-year exclusions
  for (const prev of constraints.priorYearAssignments || []) {
    const g = findParticipant(participants, prev.giver);
    const r = findParticipant(participants, prev.receiver);
    if (g && r) {
      forbidden.get(g.id).add(r.id);
    }
  }

  // 4. Forced pairs
  for (const fp of constraints.forcedPairs || []) {
    const g = findParticipant(participants, fp.giver);
    const r = findParticipant(participants, fp.receiver);
    if (!g || !r) continue;
    if (g.id === r.id) {
      diagnostics.push(`Forced pair cannot assign "${g.name}" to themselves.`);
      continue;
    }
    if (forced.has(g.id) && forced.get(g.id) !== r.id) {
      diagnostics.push(`Conflicting forced pairs for giver "${g.name}".`);
    }
    forced.set(g.id, r.id);
    // Explicit forced pair overrides soft exclusions for that exact edge.
    forbidden.get(g.id).delete(r.id);
  }

  return { forbidden, forced, diagnostics };
}

/**
 * Solve a valid Secret Santa assignment matching all constraints.
 *
 * @param {object} config Normalized Secret Santa config
 * @param {object} [options]
 * @param {() => number} [options.rng] Optional deterministic RNG for tests
 * @param {number} [options.maxSteps=200000] Backtracking node limit
 * @returns {{
 *   ok: boolean,
 *   assignments: Array<{ giverId: string, receiverId: string, giver: object, receiver: object }>,
 *   error?: string,
 *   diagnostics?: string[]
 * }}
 */
export function solveSecretSanta(config, options = {}) {
  const rng = options.rng || secureRandom;
  const maxSteps = options.maxSteps || 200000;
  const participants = config.participants || [];
  const noReciprocal = Boolean(config.constraints?.noReciprocalPairs);

  if (participants.length < 3) {
    return {
      ok: false,
      assignments: [],
      error: 'At least 3 participants are required for Secret Santa.',
      diagnostics: [],
    };
  }

  const byId = new Map(participants.map((p) => [p.id, p]));
  const { forbidden, forced, diagnostics } = buildConstraintGraph(config);

  // Check for forced-pair duplicate receivers or self-assignments
  const forcedReceivers = new Set();
  for (const [gId, rId] of forced.entries()) {
    if (gId === rId) {
      return {
        ok: false,
        assignments: [],
        error: `Forced pair assigns "${byId.get(gId)?.name}" to themselves.`,
        diagnostics,
      };
    }
    if (forcedReceivers.has(rId)) {
      return {
        ok: false,
        assignments: [],
        error: `Multiple forced pairs point to the same receiver "${byId.get(rId)?.name}".`,
        diagnostics,
      };
    }
    forcedReceivers.add(rId);
  }

  // Build initial allowed domains
  const allowed = new Map();
  for (const p of participants) {
    if (forced.has(p.id)) {
      allowed.set(p.id, [forced.get(p.id)]);
    } else {
      const forb = forbidden.get(p.id);
      const candidates = participants
        .filter((r) => !forb.has(r.id) && !forcedReceivers.has(r.id))
        .map((r) => r.id);
      if (candidates.length === 0) {
        return {
          ok: false,
          assignments: [],
          error: `No eligible recipients left for "${p.name}" after applying exclusions.`,
          diagnostics,
        };
      }
      allowed.set(p.id, shuffleArray(candidates, rng));
    }
  }

  const assigned = new Map(); // giverId -> receiverId
  const usedReceivers = new Set();

  // Pre-apply forced pairs
  for (const [gId, rId] of forced.entries()) {
    if (noReciprocal && assigned.get(rId) === gId) {
      return {
        ok: false,
        assignments: [],
        error: `Forced pairs create a reciprocal 2-cycle between "${byId.get(gId)?.name}" and "${byId.get(rId)?.name}", which violates noReciprocalPairs.`,
        diagnostics,
      };
    }
    assigned.set(gId, rId);
    usedReceivers.add(rId);
  }

  const remainingGivers = shuffleArray(
    participants.filter((p) => !assigned.has(p.id)).map((p) => p.id),
    rng
  );

  let steps = 0;

  function backtrack(unassignedIds) {
    if (unassignedIds.length === 0) return true;
    if (++steps > maxSteps) return false;

    // Most-Constrained-Variable (MCV) heuristic: pick the unassigned giver with fewest legal moves
    let bestIdx = -1;
    let bestChoices = null;

    for (let i = 0; i < unassignedIds.length; i++) {
      const gId = unassignedIds[i];
      const choices = allowed.get(gId).filter((rId) => {
        if (usedReceivers.has(rId)) return false;
        if (noReciprocal && assigned.get(rId) === gId) return false;
        return true;
      });
      if (choices.length === 0) return false; // dead end
      if (bestChoices === null || choices.length < bestChoices.length) {
        bestChoices = choices;
        bestIdx = i;
        if (choices.length === 1) break;
      }
    }

    const giverId = unassignedIds[bestIdx];
    const nextUnassigned = unassignedIds.filter((_, idx) => idx !== bestIdx);

    for (const receiverId of bestChoices) {
      assigned.set(giverId, receiverId);
      usedReceivers.add(receiverId);

      if (backtrack(nextUnassigned)) return true;

      assigned.delete(giverId);
      usedReceivers.delete(receiverId);
    }

    return false;
  }

  const solved = backtrack(remainingGivers);
  if (!solved) {
    return {
      ok: false,
      assignments: [],
      error:
        'Could not find a valid Secret Santa assignment satisfying all constraints. Try relaxing one or more exclusions or disabling noReciprocalPairs.',
      diagnostics,
    };
  }

  const assignments = participants.map((giver) => {
    const receiverId = assigned.get(giver.id);
    return {
      giverId: giver.id,
      receiverId,
      giver,
      receiver: byId.get(receiverId),
    };
  });

  return {
    ok: true,
    assignments,
    diagnostics,
  };
}
