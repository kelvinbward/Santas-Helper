/**
 * Rule parser and validator for Santa's Helper (`santas-helper`).
 * Pure zero-dependency ESM — self-contained browser mirror of `src/planner/rule-parser.mjs`.
 */

const STOP_SET_PREFIXES = /^(?:part\s+of|full|complete|entire|whole|in|from|the|a|an|all)\s+/i;
const GENERIC_SET_NAMES = new Set([
  'the', 'a', 'an', 'this', 'that', 'full', 'entire', 'whole', 'complete',
  'gift', 'box', 'boxed', 'play', 'playset', 'lego', 'starter', 'combo',
  'bundle', 'piece', 'pcs', 'pc', 'item', 'items', 'toy', 'clothes', 'shirt',
]);

export function normalizeRuleKey(str) {
  return String(str || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function cleanValue(raw) {
  return String(raw || '')
    .replace(/\([^)]*\)\s*$/g, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[.,;:|]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitClauses(text) {
  if (!text) return [];
  return String(text)
    .split(/(?:[;|\n]+|\s+[—–]\s+|(?<!\d)\.(?!\d)\s+)/)
    .map(s => s.trim())
    .filter(Boolean);
}

function pushUnique(arr, seen, value) {
  const cleaned = cleanValue(value);
  if (!cleaned) return;
  const key = normalizeRuleKey(cleaned);
  if (!key || seen.has(key)) return;
  seen.add(key);
  arr.push(cleaned);
}

export function parseItemRules(item) {
  if (!item || typeof item !== 'object') {
    return { sets: [], requires: [], pickOneGroup: null };
  }

  const sets = [];
  const seenSets = new Set();
  const requires = [];
  const seenRequires = new Set();
  let pickOneGroup = null;

  const sources = [item.groupRule, item.notes ?? item.note].filter(Boolean);

  for (const src of sources) {
    const clauses = splitClauses(src);
    for (const clause of clauses) {
      const explicitSet = clause.match(/\bset\s*:\s*([^;|,\n]+)/i);
      if (explicitSet) {
        pushUnique(sets, seenSets, explicitSet[1]);
      } else {
        const inlineSetMatches = clause.matchAll(/\b([A-Za-z0-9][A-Za-z0-9 '&-]{1,35}?)\s+Set\b/gi);
        for (const m of inlineSetMatches) {
          let candidate = m[1].trim();
          while (STOP_SET_PREFIXES.test(candidate)) {
            candidate = candidate.replace(STOP_SET_PREFIXES, '').trim();
          }
          candidate = candidate.replace(/^\d+\/\d+\s+/, '').trim();
          const norm = normalizeRuleKey(candidate);
          if (candidate.length >= 2 && !GENERIC_SET_NAMES.has(norm) && !/^\d+$/.test(norm)) {
            pushUnique(sets, seenSets, candidate);
          }
        }
      }

      const explicitReq = clause.match(/\brequires?\s*:\s*([^;|\n]+)/i);
      if (explicitReq) {
        for (const part of explicitReq[1].split(/\s*(?:,|&|\band\b|\+)\s*/i)) {
          pushUnique(requires, seenRequires, part);
        }
      }

      const prioZeroReq = clause.match(/\bpriority\s*0\s+without\s+([^;|,\n]+)/i);
      if (prioZeroReq) {
        pushUnique(requires, seenRequires, prioZeroReq[1]);
      }

      if (!pickOneGroup) {
        const explicitPick = clause.match(/\bpick\s*(?:1|one)\s*:\s*([^;|,\n]+)/i);
        if (explicitPick) {
          const val = cleanValue(explicitPick[1]);
          if (val) pickOneGroup = val;
        }
      }

      if (!pickOneGroup) {
        const dupMatch = clause.match(/\bduplicate\s+of\s+([^;|,\n]+)/i);
        if (dupMatch) {
          const val = cleanValue(dupMatch[1]);
          if (val) pickOneGroup = val;
        }
      }
    }
  }

  return { sets, requires, pickOneGroup };
}

export function matchesTarget(candidate, target) {
  if (!candidate || !target) return false;
  const t = normalizeRuleKey(target);
  if (!t) return false;

  const id = normalizeRuleKey(candidate.id ?? candidate.key ?? '');
  if (id && id === t) return true;

  const name = normalizeRuleKey(candidate.item ?? '');
  if (name && (name === t || name.includes(t))) return true;

  const combined = normalizeRuleKey(`${candidate.category ?? ''} ${candidate.item ?? ''}`);
  if (combined && combined.includes(t)) return true;

  const tokens = t.split(/[^a-z0-9]+/).filter(tok => tok.length >= 2);
  if (tokens.length >= 2 && combined) {
    return tokens.every(tok => combined.includes(tok));
  }

  return false;
}

export function validateSelectionRules(selectedItems, allItems = selectedItems) {
  const selected = Array.isArray(selectedItems) ? selectedItems : [];
  const violations = [];

  const parsedByIndex = selected.map(it => ({
    item: it,
    id: String(it.id ?? it.key ?? it.item ?? ''),
    rules: parseItemRules(it),
  }));

  for (const entry of parsedByIndex) {
    for (const reqTarget of entry.rules.requires) {
      const satisfied = parsedByIndex.some(
        other => other.id !== entry.id && matchesTarget(other.item, reqTarget)
      );
      if (!satisfied) {
        const existsInPool = Array.isArray(allItems)
          ? allItems.some(a => String(a.id ?? a.key ?? a.item ?? '') !== entry.id && matchesTarget(a, reqTarget))
          : false;
        violations.push({
          type: 'requires',
          itemId: entry.id,
          item: entry.item.item || entry.id,
          target: reqTarget,
          message: existsInPool
            ? `"${entry.item.item || entry.id}" requires "${reqTarget}", which is not in the selection.`
            : `"${entry.item.item || entry.id}" requires "${reqTarget}", which was not found in the selection or item pool.`,
        });
      }
    }
  }

  const pickGroups = new Map();
  for (const entry of parsedByIndex) {
    if (!entry.rules.pickOneGroup) continue;
    const normGroup = normalizeRuleKey(entry.rules.pickOneGroup);
    if (!pickGroups.has(normGroup)) {
      pickGroups.set(normGroup, { label: entry.rules.pickOneGroup, members: [] });
    }
    pickGroups.get(normGroup).members.push(entry);
  }

  for (const [, groupObj] of pickGroups.entries()) {
    for (const entry of parsedByIndex) {
      if (groupObj.members.some(m => m.id === entry.id)) continue;
      if (matchesTarget(entry.item, groupObj.label)) {
        groupObj.members.push(entry);
      }
    }
    if (groupObj.members.length > 1) {
      const names = groupObj.members.map(m => m.item.item || m.id);
      const ids = groupObj.members.map(m => m.id);
      violations.push({
        type: 'pick_one',
        itemId: ids[0],
        item: names[0],
        group: groupObj.label,
        conflictsWith: ids.slice(1),
        message: `Pick 1 conflict in group "${groupObj.label}": multiple items selected (${names.join(', ')}).`,
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}
