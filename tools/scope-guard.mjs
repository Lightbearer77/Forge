// Goal-scope guard for claude-publish.mjs. Pure: no I/O, no imports, so the
// test suite can exercise every rule directly.
//
// Why it exists: several Claude projects (one per goal) may publish to
// forge-sync.json. Whole-record LWW means a wrong-goal or stale write wins
// silently, so each run declares ONE goal (or --admin) and is refused,
// whole, if any entry steps outside it. Nothing is merged on a refusal.
//
// A guard rail, not a lock: a session with push access could still write the
// file by hand. CLAUDE.md says not to.

export const GOALS = ['G1', 'G2', 'G3', 'G4']; // mirrors lib/model.js (a test keeps them equal)

// Same fallback normalizeTask / normalizeMilestone apply to a missing or invalid goal.
const effectiveGoal = (raw) => (GOALS.includes(raw && raw.goal) ? raw.goal : 'G1');

export const parseScopeArgs = (argv) => {
  let changesPath = '';
  let goal = null;
  let admin = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--admin') admin = true;
    else if (a === '--goal') goal = argv[++i] || '';
    else if (a.startsWith('--goal=')) goal = a.slice(7);
    else if (a.startsWith('--')) return { error: `Unknown option ${a}` };
    else if (!changesPath) changesPath = a;
    else return { error: `Unexpected argument ${a}` };
  }
  if (!changesPath) return { error: 'Missing changes file' };
  if (admin && goal !== null) return { error: 'Use --goal <G1-G4> or --admin, not both' };
  if (!admin && !GOALS.includes(goal)) return { error: `Say which goal this run is for: --goal ${GOALS.join('|')} (or --admin)` };
  return { changesPath, goal: admin ? null : goal, admin };
};

export const checkScope = ({ changes, current, goal = null, admin = false }) => {
  const violations = [];
  const warnings = [];
  let checked = 0;

  if (!admin && !GOALS.includes(goal)) {
    return { ok: false, violations: [`goal must be one of ${GOALS.join(', ')} (or run with --admin)`], warnings, checked };
  }

  if (!admin && Array.isArray(changes.runes) && changes.runes.length) {
    violations.push('runes are not tied to a goal, so only --admin runs may change them');
  }

  for (const kind of ['tasks', 'milestones']) {
    const noun = kind === 'tasks' ? 'task' : 'milestone';
    const liveById = new Map((current[kind] || []).map((r) => [r.id, r]));
    const seen = new Set();

    for (const e of changes[kind] || []) {
      checked++;
      if (!e || typeof e.id !== 'string' || !e.id) { violations.push(`${noun} (no id): every entry needs an id`); continue; }
      const label = `${noun} ${e.id}`;
      if (seen.has(e.id)) { violations.push(`${label}: appears twice in this change set`); continue; }
      seen.add(e.id);

      const cur = liveById.get(e.id);
      const tomb = e.deleted === true;

      if (!Number.isFinite(Number(e.updatedAt)) || e.updatedAt === null || e.updatedAt === '') {
        violations.push(`${label}: updatedAt (ms) is required`);
      } else if (cur && Number(e.updatedAt) <= Number(cur.updatedAt || 0)) {
        violations.push(`${label}: updatedAt is not newer than the live record, so the merge would silently keep the live one`);
      }

      if (tomb && !cur) violations.push(`${label}: cannot delete a record that does not exist`);

      // Stale-read protection (optional): baseUpdatedAt = the record's updatedAt when you read it.
      if (e.baseUpdatedAt !== undefined) {
        if (!cur) violations.push(`${label}: baseUpdatedAt given but the record does not exist`);
        else if (Number(e.baseUpdatedAt) !== Number(cur.updatedAt)) {
          violations.push(`${label}: changed since you read it (you saw ${e.baseUpdatedAt}, live is ${cur.updatedAt}). Re-read and rebuild this entry`);
        }
      } else if (cur) {
        warnings.push(`${label}: no baseUpdatedAt, so a stale read cannot be detected`);
      }

      if (admin) continue;

      if (cur && effectiveGoal(cur) !== goal) {
        violations.push(`${label}: belongs to ${effectiveGoal(cur)}, but this run is ${goal}`);
      }
      if (!tomb) {
        if (!GOALS.includes(e.goal)) violations.push(`${label}: needs an explicit goal (a missing goal would silently become G1)`);
        else if (e.goal !== goal) violations.push(`${label}: sets goal ${e.goal}, but this run is ${goal}`);
      } else if (e.goal !== undefined && e.goal !== goal) {
        violations.push(`${label}: tombstone names goal ${e.goal}, but this run is ${goal}`);
      }

      if (kind === 'milestones') {
        if (tomb && cur && cur.completed) {
          violations.push(`${label}: completed milestones cannot be deleted by a goal run (completion is Connor's call)`);
        } else if (!tomb && !!e.completed !== !!(cur && cur.completed)) {
          violations.push(`${label}: milestone completion is manual, so only --admin may change it, and only on Connor's word`);
        }
      }
    }
  }

  return { ok: violations.length === 0, violations, warnings, checked };
};
