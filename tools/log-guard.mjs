// Commentary-log guard for claude-log.mjs. Pure: no I/O, no imports, so the
// test suite can exercise every rule directly.
//
// What the log is: one append-only JSONL file per goal, commentary/G1..G4.jsonl.
// Each goal's Claude project writes ONLY its own file and may read all four.
// It carries dated observations (evidence, decisions, notes) that don't belong
// in a task's notes field and would otherwise be lost before the annual report.
// The app never reads it, and it never rides forge-sync.json.
//
// Append-only is enforced three ways: the tool only ever emits "existing file
// + new lines"; appendOnly() proves that byte-for-byte before output; and a
// correction is a NEW entry that points at the old one with `corrects`.
//
// A guard rail, not a lock: a session with push access could still write the
// file by hand. CLAUDE.md says not to.

export const GOALS = ['G1', 'G2', 'G3', 'G4']; // mirrors lib/model.js (a test keeps them equal)
export const LOG_DIR = 'commentary';
export const logPath = (goal) => `${LOG_DIR}/${goal}.jsonl`;

export const MAX_TEXT = 2000;
export const MAX_SHORT = 60;
const ALLOWED = ['goal', 'date', 'text', 'ref', 'topic', 'who', 'counts', 'corrects'];
const DAY_MS = 24 * 60 * 60 * 1000;

export const parseLogArgs = (argv) => {
  let entriesPath = '';
  let goal = null;
  let admin = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--admin') admin = true;
    else if (a === '--goal') goal = argv[++i] || '';
    else if (a.startsWith('--goal=')) goal = a.slice(7);
    else if (a.startsWith('--')) return { error: `Unknown option ${a}` };
    else if (!entriesPath) entriesPath = a;
    else return { error: `Unexpected argument ${a}` };
  }
  if (!entriesPath) return { error: 'Missing entries file' };
  if (!GOALS.includes(goal)) return { error: `Say which goal's log this is: --goal ${GOALS.join('|')} (add --admin when the Coach project writes it)` };
  return { entriesPath, goal, admin };
};

// A real calendar date, written YYYY-MM-DD.
const isIsoDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// Existing file text -> { records, warnings }. A line that does not parse is
// kept as-is in the file (we never rewrite it) but cannot be dedupe-checked.
export const parseLog = (text) => {
  const records = [];
  const warnings = [];
  const lines = String(text || '').split('\n');
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === 'object' && !Array.isArray(r)) records.push(r);
      else warnings.push(`line ${i + 1} of the existing log is not an entry object; it is kept untouched`);
    } catch {
      warnings.push(`line ${i + 1} of the existing log does not parse; it is kept untouched`);
    }
  });
  return { records, warnings };
};

export const checkEntries = ({ entries, existingText = '', current = {}, goal, admin = false, now = Date.now() }) => {
  const violations = [];
  const warnings = [];

  if (!GOALS.includes(goal)) {
    return { ok: false, violations: [`goal must be one of ${GOALS.join(', ')}`], warnings, lines: [] };
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, violations: ['entries must be a non-empty list'], warnings, lines: [] };
  }

  const { records: existing, warnings: logWarnings } = parseLog(existingText);
  warnings.push(...logWarnings);
  const existingIds = new Set(existing.map((r) => r.id).filter(Boolean));
  const seenKeys = new Set(existing.map((r) => `${r.goal}|${r.date}|${r.text}`));
  const liveRefs = new Map();
  for (const r of [...(current.tasks || []), ...(current.milestones || [])]) {
    if (r && r.id && r.deleted !== true) liveRefs.set(r.id, r);
  }

  const batchIds = new Set();
  const lines = [];
  const by = admin ? 'Claude:admin' : `Claude:${goal}`;

  entries.forEach((e, i) => {
    const label = `entry ${i + 1}`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) { violations.push(`${label}: must be an object`); return; }

    for (const k of Object.keys(e)) {
      if (!ALLOWED.includes(k)) violations.push(`${label}: unknown field "${k}" (allowed: ${ALLOWED.join(', ')}). id, ts and by are set by the tool`);
    }

    if (!GOALS.includes(e.goal)) violations.push(`${label}: needs an explicit goal`);
    else if (e.goal !== goal) violations.push(`${label}: is for ${e.goal}, but this run writes ${goal}'s log`);

    if (!isIsoDate(e.date)) violations.push(`${label}: date must be a real calendar date, YYYY-MM-DD`);
    else if (new Date(`${e.date}T00:00:00Z`).getTime() > now + 1.5 * DAY_MS) violations.push(`${label}: date ${e.date} is in the future`);

    if (typeof e.text !== 'string' || !e.text.trim()) violations.push(`${label}: text is required`);
    else if (e.text.length > MAX_TEXT) violations.push(`${label}: text is ${e.text.length} characters, the limit is ${MAX_TEXT}. Split it into entries`);

    for (const k of ['topic', 'who']) {
      if (e[k] === undefined) continue;
      if (typeof e[k] !== 'string' || !e[k].trim() || e[k].length > MAX_SHORT) violations.push(`${label}: ${k} must be a short non-empty string (up to ${MAX_SHORT} characters)`);
    }
    if (e.counts !== undefined && typeof e.counts !== 'boolean') violations.push(`${label}: counts must be true or false`);

    if (e.ref !== undefined) {
      if (typeof e.ref !== 'string' || !e.ref) violations.push(`${label}: ref must be a task or milestone id`);
      else if (!liveRefs.has(e.ref)) violations.push(`${label}: ref ${e.ref} is not a live task or milestone in forge-sync.json`);
      else {
        const rg = GOALS.includes(liveRefs.get(e.ref).goal) ? liveRefs.get(e.ref).goal : 'G1';
        if (rg !== goal) warnings.push(`${label}: ref ${e.ref} belongs to ${rg}, not ${goal}`);
      }
    }

    if (e.corrects !== undefined) {
      if (typeof e.corrects !== 'string' || !existingIds.has(e.corrects)) violations.push(`${label}: corrects ${JSON.stringify(e.corrects)} is not the id of an entry already in ${goal}'s log`);
    }

    // The same observation written twice (a retried run) is refused, not doubled.
    if (typeof e.text === 'string' && isIsoDate(e.date)) {
      const key = `${e.goal}|${e.date}|${e.text}`;
      if (seenKeys.has(key)) violations.push(`${label}: the same text is already logged for ${e.date}`);
      seenKeys.add(key);
    }

    // id and ts belong to the tool, so an author cannot backdate or spoof a stamp.
    let id = `c_${goal}_${now}${i ? `_${i}` : ''}`;
    while (existingIds.has(id) || batchIds.has(id)) id += 'x';
    batchIds.add(id);

    const rec = { id, ts: now, date: e.date, goal: e.goal, by };
    for (const k of ['ref', 'topic', 'who', 'counts', 'corrects']) if (e[k] !== undefined) rec[k] = e[k];
    rec.text = typeof e.text === 'string' ? e.text.trim() : e.text;
    lines.push(JSON.stringify(rec));
  });

  return { ok: violations.length === 0, violations, warnings, lines };
};

// existing + new lines. The old bytes are never altered; a final newline is
// added only when the old file lacked one.
export const buildAppended = (existingText, lines) => {
  const base = String(existingText || '');
  const joiner = base && !base.endsWith('\n') ? '\n' : '';
  return `${base}${joiner}${lines.join('\n')}\n`;
};

// The last gate before output: the new file must begin with the old one, byte
// for byte, and add only whole lines.
export const appendOnly = (existingText, nextText) => {
  const base = String(existingText || '');
  const next = String(nextText || '');
  if (!next.startsWith(base)) return false;
  const added = next.slice(base.length);
  return added === '' || added.endsWith('\n');
};
