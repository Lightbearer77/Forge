#!/usr/bin/env node
// Claude-side publish discipline, mechanized. Fetches the CURRENT
// forge-sync.json from origin/main with git (works public or private, using
// the clone's own access), merges your changes into it with the repo's tested LWW
// engine, and emits the full merged snapshot to stdout — ready to write over
// forge-sync.json, commit and push. This ordering is what guarantees a publish can
// never clobber a phone push you haven't seen.
//
// Usage: node tools/claude-publish.mjs my-changes.json --goal G4 > merged.json
//        node tools/claude-publish.mjs my-changes.json --admin  > merged.json
//   my-changes.json = { "tasks": [...], "milestones": [...], "runes": [...] }
//   (entries need id + updatedAt in ms; tombstones = { id, updatedAt, deleted: true })
//
// Every run names ONE goal (--goal G1..G4) or --admin. A goal run is refused,
// whole, if any entry touches another goal's record, omits its goal, completes
// a milestone, or touches runes (see tools/scope-guard.mjs). --admin is for
// repairs from the Productivity System Coach project only. Optional per-entry
// `baseUpdatedAt` (the record's updatedAt when you read it) rejects stale reads.

import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { checkScope, parseScopeArgs } from './scope-guard.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stage = mkdtempSync(join(tmpdir(), 'publish-'));
for (const name of ['constants', 'model', 'sync', 'selectors']) {
  const src = readFileSync(join(root, 'lib', `${name}.js`), 'utf8')
    .replace(/from '\.\/model'/g, "from './model.mjs'")
    .replace(/from '\.\/constants'/g, "from './constants.mjs'");
  writeFileSync(join(stage, `${name}.mjs`), src);
}
const { mergeSyncFile, SYNC_FILE_VERSION } =
  await import(pathToFileURL(join(stage, 'sync.mjs')).href);

const args = parseScopeArgs(process.argv.slice(2));
if (args.error) {
  console.error(`${args.error}\nUsage: claude-publish.mjs <changes.json> (--goal G1|G2|G3|G4 | --admin)`);
  process.exit(1);
}
const { changesPath, goal, admin } = args;
const changes = JSON.parse(readFileSync(changesPath, 'utf8'));

// Current published state. A failed fetch stops here — never merge into a
// stale copy. A repo without the file yet is a clean slate.
let current = { tasks: [], milestones: [], runes: [] };
const git = (...args) => execFileSync('git', ['-C', root, ...args],
  { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
try {
  git('fetch', '--quiet', 'origin', 'main');
  if (git('ls-tree', 'FETCH_HEAD', '--', 'forge-sync.json').trim()) {
    current = JSON.parse(git('show', 'FETCH_HEAD:forge-sync.json'));
  }
} catch (e) {
  console.error(`Could not read the current sync file from origin/main: ${e.message}`);
  process.exit(1);
}

// Scope check against the CURRENT published state, before anything is merged.
const scope = checkScope({ changes, current, goal, admin });
for (const w of scope.warnings) console.error(`warning: ${w}`);
if (!scope.ok) {
  console.error(`REFUSED (${admin ? 'admin' : goal}): nothing was merged.`);
  for (const v of scope.violations) console.error(`  - ${v}`);
  process.exit(2);
}
console.error(`Scope: ${admin ? 'admin' : goal} · ${scope.checked} entries checked · ok`);

// Direction: published file = "local", your changes = "incoming".
// LWW + tombstones + absence-keeps do the rest.
const merged = mergeSyncFile(
  current.tasks || [],
  { tasks: changes.tasks || [], milestones: changes.milestones || [], runes: changes.runes || [] },
  current.milestones || [],
  current.runes || []
);

const out = {
  version: SYNC_FILE_VERSION,
  lastUpdated: new Date().toISOString(),
  updatedBy: admin ? 'Claude:admin' : `Claude:${goal}`,
  tasks: merged.merged,
  milestones: merged.milestones.merged,
  runes: merged.runes.merged,
};

console.error(`Tasks:      ${merged.report.inserted} new · ${merged.report.updated} updated · ${merged.report.deletedApplied} removed · ${merged.report.localWon} kept`);
console.error(`Milestones: ${merged.report.milestones.inserted} new · ${merged.report.milestones.updated} updated · ${merged.report.milestones.deletedApplied} removed · ${merged.report.milestones.localWon} kept`);
console.error(`Runes:      ${merged.report.runes.inserted} new · ${merged.report.runes.updated} updated · ${merged.report.runes.deletedApplied} removed · ${merged.report.runes.localWon} kept`);
console.log(JSON.stringify(out, null, 2));
