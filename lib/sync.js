// ─── forge-sync.json: the Claude ⇄ Forge bridge ───
//
// PROTOCOL (v1, ratified Eta 2026):
//   {
//     "version": 1,
//     "lastUpdated": "<ISO-8601>",
//     "updatedBy": "Claude" | "Forge" | <agent>,
//     "tasks": [ { ...camelCase task fields, updatedAt: <ms>, deleted?: true } ]
//   }
//
// SEMANTICS — the load-bearing rules:
//   · The file is a set of UPSERTS and TOMBSTONES. A task absent from the
//     file means "no opinion" — partial patches and full snapshots are both
//     valid files. Absence NEVER deletes.
//   · Deletion is an explicit tombstone: { id, updatedAt, deleted: true }.
//   · Conflict resolution is whole-task last-write-wins on `updatedAt` (ms).
//     STRICTLY greater wins; a tie keeps local (no churn, no ping-pong).
//   · Tombstones participate in LWW symmetrically: a newer tombstone kills a
//     live task; a newer live edit resurrects a tombstoned one.
//   · Field-level merging is deliberately NOT done — whole-task LWW is
//     predictable and debuggable; field merges invite silent corruption.
//   · The file may also carry an optional `milestones: []` array with the
//     exact same upsert+tombstone+LWW semantics. Absence = no opinion.
//
// USAGE CONTRACT: mergeSyncFile must receive local tasks INCLUDING
// tombstones (getAllTasks({ includeDeleted: true })), or a stale file entry
// could resurrect a task the user deleted.

import { normalizeTask, normalizeMilestone, normalizeRune } from './model';

export const SYNC_FILE_VERSION = 1;
export const DEFAULT_SYNC_URL =
  'https://raw.githubusercontent.com/Lightbearer77/Forge/main/forge-sync.json';

// Pure merge. Returns:
//   merged  — full post-merge task list (tombstones included)
//   changed — only the tasks that need persisting
//   report  — counts for the UI: { inserted, updated, deletedApplied,
//             localWon, skipped, total }
const emptyReport = () =>
  ({ inserted: 0, updated: 0, deletedApplied: 0, localWon: 0, skipped: 0, total: 0 });

// One engine for any collection: whole-record LWW, strictly-greater wins,
// tombstones symmetric, absence = no opinion. Live records need a name;
// tombstones only need an id.
const mergeCollection = (localArr, incomingArr, normalize) => {
  const report = emptyReport();
  const byId = new Map();
  for (const r of localArr) byId.set(r.id, r);
  const changed = [];

  const incoming = Array.isArray(incomingArr) ? incomingArr : [];
  report.total = incoming.length;

  for (const raw of incoming) {
    const inc = normalize(raw);
    if (!inc) { report.skipped++; continue; }
    if (!inc.name && !inc.deleted) { report.skipped++; continue; }

    const local = byId.get(inc.id);
    if (!local) {
      byId.set(inc.id, inc);
      changed.push(inc);
      if (inc.deleted) report.deletedApplied++;
      else report.inserted++;
      continue;
    }

    if ((inc.updatedAt || 0) > (local.updatedAt || 0)) {
      byId.set(inc.id, inc);
      changed.push(inc);
      if (inc.deleted && !local.deleted) report.deletedApplied++;
      else report.updated++;
    } else {
      report.localWon++;
    }
  }

  return { merged: [...byId.values()], changed, report };
};

// Tasks keep the original return shape (merged/changed/report at top level);
// milestone results ride alongside. Pass local milestones INCLUDING
// tombstones, same as tasks.
export const mergeSyncFile = (localTasks, fileJson, localMilestones = [], localRunes = []) => {
  const t = mergeCollection(localTasks, fileJson?.tasks, normalizeTask);
  const m = mergeCollection(localMilestones, fileJson?.milestones, normalizeMilestone);
  const r = mergeCollection(localRunes, fileJson?.runes, normalizeRune);
  const report = { ...t.report, milestones: m.report, runes: r.report };
  return {
    merged: t.merged,
    changed: t.changed,
    milestones: { merged: m.merged, changed: m.changed },
    runes: { merged: r.merged, changed: r.changed },
    report,
  };
};

// Serialize for the outbound direction (and for tests / snapshots).
export const serializeTasks = (tasks, updatedBy = 'Forge', milestones = undefined, runes = undefined) => ({
  version: SYNC_FILE_VERSION,
  lastUpdated: new Date().toISOString(),
  updatedBy,
  tasks,
  ...(milestones ? { milestones } : {}),
  ...(runes ? { runes } : {}),
});

// ─── Outbound: publish the full local state as a snapshot ───
// Both parties follow the same discipline: fetch → merge → THEN push a full
// snapshot (tasks + milestones, tombstones included, true updatedAt values).
// Receivers merge by LWW, so a snapshot containing stale entries simply
// loses those entries at merge time — pushing can never roll anyone back.
const SYNC_API = 'https://api.github.com/repos/Lightbearer77/Forge/contents/forge-sync.json';

// btoa handles ASCII only; encode UTF-8 safely for task names with any glyphs.
const toBase64Utf8 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

const SYNC_BLOB_API = 'https://api.github.com/repos/Lightbearer77/Forge/git/blobs';
const MAX_PUSH_ATTEMPTS = 3;

// Merge-then-push, as the discipline above says. The remote file is read at
// EXACTLY the sha the PUT will replace: probe the sha first, read that blob,
// merge it into the local snapshot (LWW, so nothing newer is ever rolled
// back), then PUT with the same sha. If anyone published in between, GitHub
// refuses the PUT (409/422) and we start over from the new file, at most
// MAX_PUSH_ATTEMPTS times.
//
// Returns { pushed, changed, report }. `changed` holds the records that
// arrived from the remote file during the merge (they beat the local copy).
// The caller must save them locally, because the file now contains them.
export const pushSyncFile = async ({ token, tasks, milestones, runes = [] }) => {
  if (!token) throw new Error('No sync token configured (Settings).');
  const headers = {
    Authorization: `token ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    // 1. Current sha (absent on first publish). The object media type still
    //    returns the sha once the file passes 1 MB.
    let sha;
    const probe = await fetch(`${SYNC_API}?t=${Date.now()}`, {
      headers: { ...headers, Accept: 'application/vnd.github.object+json' },
    });
    if (probe.ok) sha = (await probe.json()).sha;
    else if (probe.status !== 404) throw new Error(`Sync push probe failed: HTTP ${probe.status}`);

    // 2. The remote file as of that sha (blobs work at any size).
    let remote = null;
    if (sha) {
      const blob = await fetch(`${SYNC_BLOB_API}/${sha}`, {
        headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
      });
      if (!blob.ok) throw new Error(`Sync push could not read the current file: HTTP ${blob.status}`);
      remote = await blob.json();
      if (remote?.version !== SYNC_FILE_VERSION) {
        throw new Error(`Unsupported sync file version: ${remote?.version}`);
      }
    }

    // 3. Merge remote into local. Absence = no opinion, so records only the
    //    remote has are kept, and a newer remote tombstone or edit wins.
    const m = mergeSyncFile(tasks, remote, milestones, runes);
    const body = serializeTasks(m.merged, 'Forge', m.milestones.merged, m.runes.merged);
    const payload = {
      message: `Forge push: ${m.merged.length} tasks, ${m.milestones.merged.length} milestones, ${m.runes.merged.length} runes`,
      content: toBase64Utf8(JSON.stringify(body, null, 2)),
      branch: 'main',
      ...(sha ? { sha } : {}),
    };

    // 4. Replace exactly the version we merged against.
    const res = await fetch(SYNC_API, { method: 'PUT', headers, body: JSON.stringify(payload) });
    if (res.status === 409 || res.status === 422) {
      if (attempt < MAX_PUSH_ATTEMPTS) continue;
      throw new Error('Sync push kept colliding with another publish. Wait a moment and push again.');
    }
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Sync push failed: HTTP ${res.status} ${detail.slice(0, 120)}`);
    }
    return {
      pushed: m.merged.length + m.milestones.merged.length + m.runes.merged.length,
      changed: { tasks: m.changed, milestones: m.milestones.changed, runes: m.runes.changed },
      report: m.report,
    };
  }
};

// Fetch the sync file, cache-busted.
//   · token   → GitHub Contents API, signed in. Works public or private.
//   · no token → raw URL. Works only while the repo is public.
// A configured token that fails is an ERROR, never a silent fall back to the
// anonymous URL: a fallback would hide a dead token until the repo goes private.
// Anonymous 404 → null (nothing published, or the repo is private).
export const fetchSyncFile = async ({ token = '' } = {}) => {
  const auth = String(token || '').trim();
  const headers = { 'Cache-Control': 'no-cache' };
  if (auth) {
    headers.Authorization = `token ${auth}`;
    headers.Accept = 'application/vnd.github.raw+json';
  }
  const res = await fetch(`${auth ? SYNC_API : DEFAULT_SYNC_URL}?t=${Date.now()}`, { headers });
  if (auth && (res.status === 401 || res.status === 403)) {
    throw new Error(`GitHub refused the sync token (HTTP ${res.status}). Check it in Settings.`);
  }
  if (auth && res.status === 404) {
    throw new Error('Sync file not found. The token may not have access to the Forge repo.');
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Sync fetch failed: HTTP ${res.status}`);
  const json = await res.json();
  if (json?.version !== SYNC_FILE_VERSION) {
    throw new Error(`Unsupported sync file version: ${json?.version}`);
  }
  return json;
};
