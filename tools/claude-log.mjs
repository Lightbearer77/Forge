#!/usr/bin/env node
// Append dated commentary to a goal's log. Fetches the CURRENT commentary file
// (and forge-sync.json, to check refs) from origin/main with git, validates the
// new entries, and emits the full new file to stdout: the old bytes untouched
// plus the new lines. Write that over commentary/G#.jsonl, commit, push.
//
// Usage: node tools/claude-log.mjs entries.json --goal G2 > commentary/G2.jsonl
//        node tools/claude-log.mjs entries.json --goal G2 --admin > commentary/G2.jsonl
//   entries.json = { "entries": [ { "goal": "G2", "date": "2026-12-18",
//     "text": "...", "ref": "f26_033", "topic": "reliable", "who": "Robbie",
//     "counts": true, "corrects": "<earlier entry id>" } ] }
//   Only goal, date and text are required. id, ts and by are set here.
//
// Each goal's project writes only its own log. The run is refused, whole (exit 2,
// nothing on stdout), if any entry is for another goal, has a bad date, points at
// a ref that does not exist, repeats an existing entry, or corrects an id that is
// not in the log. Rules live in tools/log-guard.mjs; tests are section 9 of
// `npm test`. Commit messages start with [G#] (or [admin]).

import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { checkEntries, buildAppended, appendOnly, parseLogArgs, logPath } from './log-guard.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = parseLogArgs(process.argv.slice(2));
if (args.error) {
  console.error(`${args.error}\nUsage: claude-log.mjs <entries.json> --goal G1|G2|G3|G4 [--admin]`);
  process.exit(1);
}
const { entriesPath, goal, admin } = args;

let input;
try {
  input = JSON.parse(readFileSync(entriesPath, 'utf8'));
} catch (e) {
  console.error(`Could not read ${entriesPath}: ${e.message}`);
  process.exit(1);
}

// Current published state. A failed fetch stops here: never append to a stale copy.
const git = (...a) => execFileSync('git', ['-C', root, ...a],
  { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
let existingText = '';
let current = { tasks: [], milestones: [] };
try {
  git('fetch', '--quiet', 'origin', 'main');
  if (git('ls-tree', 'FETCH_HEAD', '--', 'forge-sync.json').trim()) {
    current = JSON.parse(git('show', 'FETCH_HEAD:forge-sync.json'));
  }
  if (git('ls-tree', 'FETCH_HEAD', '--', logPath(goal)).trim()) {
    existingText = git('show', `FETCH_HEAD:${logPath(goal)}`);
  }
} catch (e) {
  console.error(`Could not read the current files from origin/main: ${e.message}`);
  process.exit(1);
}

const result = checkEntries({ entries: input.entries, existingText, current, goal, admin });
for (const w of result.warnings) console.error(`warning: ${w}`);
if (!result.ok) {
  console.error(`REFUSED (${goal}${admin ? ', admin' : ''}): nothing was appended.`);
  for (const v of result.violations) console.error(`  - ${v}`);
  process.exit(2);
}

const next = buildAppended(existingText, result.lines);
if (!appendOnly(existingText, next)) {
  console.error('REFUSED: the new file would not start with the old one. Nothing was appended.');
  process.exit(2);
}

console.error(`Log: ${goal}${admin ? ' (admin)' : ''} · ${result.lines.length} entr${result.lines.length === 1 ? 'y' : 'ies'} appended · ${logPath(goal)}`);
process.stdout.write(next);
