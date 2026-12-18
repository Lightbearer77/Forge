# CLAUDE.md — The Forge (native)

Instructions for any Claude instance working on this repo. Written by Claude
Fable 5 at handoff (Theta 6, 2026 / Jul 17) after building v0.1.0 → v0.4.0
with Connor. Read this fully before changing anything.

## What this is

Native Android task manager for Connor's four-goal life system (G1–G4),
running on his 13-month Greek calendar. Companion app to The Hearth
(calendar); both share `lib/constants.js` VERBATIM — a change to the
calendar math in either repo must be copied to the other and both test
suites must stay green.

Stack: Expo SDK 54 · React Native 0.81.5 · expo-sqlite · EAS `preview`
profile → standalone APK. Owner `lightbearer77`, EAS project id
`6764deaf-e1ff-49d7-b6c8-c49a545afc7a`.

## Current state (v0.4.0)

- Eta ✓ foundation: schema, sync engine, minimal list, seed proven on device
- Theta ✓ views: task editor (auto Greek-month + ISO-week tags from due
  date), Kanban (paged lanes, move chevrons), Greek-month calendar (due
  banners, day sheet, add-for-date), dashboard (stats, per-goal bars,
  overdue/due-soon)
- Iota ✓ milestones (first-class, taskIds-linked), dependencies (blockedBy
  + 🔒 badges), subtasks (parentId, quick-add, n/m progress)
- Kappa-1 ✓ bidirectional sync: settings table (schema v3), in-app push
  with on-device fine-grained token, Share-sheet export
- Test suite: `npm test` → **3,498 assertions**, zero deps. Any change to
  lib/ must keep it green; engine changes must EXTEND it.

## Settled decisions — do not re-open

1. **Schema is a full web-Forge superset from day one** so the eventual
   web→native import is lossless; behavior ships by phase. Columns exist
   before their features.
2. **`status` is authoritative over `completed`.** normalizeTask derives
   completed from status; never trust a bare completed flag.
3. **Milestone completion is MANUAL.** Linked-task progress (n/m) is
   derived and displayed, but the app never auto-completes a milestone —
   evidence informs, Connor judges. Do not "fix" this.
4. **Sync conflict resolution is whole-record LWW on `updatedAt` (ms).**
   Strictly greater wins; a tie keeps local. No field-level merging, ever.
5. **Deletion is a tombstone** (`deleted: true` + fresh updatedAt), never a
   row removal, and tombstones participate in LWW symmetrically: newer
   tombstone kills live, newer live resurrects tombstone.
6. **Absence = no opinion.** A record missing from a sync file is never a
   deletion. Partial patches and full snapshots are both valid files.
7. **Lists and board show top-level tasks only; orphans surface.** A child
   whose parent is missing/tombstoned appears at top level — subtasks must
   never silently vanish.
8. **Recurrence column is inert.** HabitNow owns recurring habits at this
   layer. Do not build task recurrence without Connor asking.
9. Local edits set `updatedAt = Date.now()` BEFORE saveTask; the sync path
   writes merge-decided timestamps through untouched.
10. **Sections are the Asana model: `goal` = project, `section` = section,
    scoped to its goal.** The same `section` string under two goals (e.g.
    "Identity & Practice" under both G1 and G2) is two distinct nodes, not
    one that spans goals. `lib/selectors.js` `buildGoalSections` returns
    the two-level tree; every node's identity is the composite
    `sectionKey(goal, section)`, never the bare section string.
    `components/SectionSidebar.jsx` (drawer) and
    `components/SectionDetailView.jsx` (filtered task list) are the UI.
    An earlier flat, cross-goal version (`ProjectSidebar.jsx` /
    `ProjectDetailView.jsx` / `buildProjects`, committed Theta 4/Aug 1) was
    fully replaced, not extended — those files and functions no longer
    exist. If you see references to them anywhere, the reference is stale.
11. **List/section filtering: `SectionDetailView` was RETAINED, not
    replaced by a filtered List view** (Option 2 of a three-option
    analysis; do not re-run that analysis). Filter state is one shared
    object — `{ hideCompleted, hideFlagged, goals, statuses, priorities }`
    (`hideFlagged` added v0.10.3 at Connor's request; it hides OPEN flagged
    tasks only, via `isFlagged`) — persisted
    on-device at settings key `listFilters`, never synced via
    forge-sync.json. Empty arrays mean UNCONSTRAINED, not "show none";
    composition across dimensions is strict AND (hideCompleted +
    statuses:['done'] correctly yields zero results — this is not a bug to
    fix). `components/FilterBar.jsx` is the one shared control, mounted
    twice: List view (`showGoals`) and `SectionDetailView`
    (`showGoals={false}`, since a section is already goal-scoped). Filters
    apply only to the rows being listed — top-level tasks in List view,
    root tasks in section detail — never to a surviving parent's already-
    rendered children, and never to `SectionDetailView`'s stat row,
    progress bar, or milestone panel, which represent unfiltered section
    truth. `lib/selectors.js` exposes `DEFAULT_FILTERS`, `sanitizeFilters`,
    `applyFilters`, `filterCount`.

12. **Viability flag + `retired` status (schema v5).** Added so the weekly
    WA viability review can retire tasks that no longer lead to their goal
    without poisoning the completion data. Do not re-open.
    - `retired` is a **status** (in `STATUSES`, NOT in `BOARD_STATUSES` — the
      board never gets a lane for it). It is neither done nor missed:
      `completed` stays false, and retired tasks are excluded from `open`,
      section `total`/`progress`, subtask n/m, and milestone n/m. A **retired
      blocker unblocks its dependents** (`isBlocked`, `buildTriggers`).
    - Two columns: `flag` (`''` | `flagged` | `obsolete` | `wrong-scope` |
      `plan-changed` | `needs-rewrite`) and `flagDate`. `flagged` is the
      one-tap quick flag; the other values are the *reason* and are what the
      MA reads. A retired task keeps its reason; `flagDate` is when the flag
      was raised and is **re-stamped at retirement** (that is how retirements
      are counted per Greek month — `dashboardStats.retiredThisMonth`).
    - A flagged task is still **open** but never **behind**: `isOverdue`,
      due-soon, and notifications all skip it. It surfaces on the Dashboard
      FLAGGED list (oldest flag first), which is the WA review worklist.
    - No `replaced_by` field (adopt-first): rewrite a task in place, then
      clear its flag.
    - **Flagged tasks render yellow everywhere** (red in v0.10.1, bright
      yellow in v0.10.2, toned to a dark yellow fill with a bright border in
      v0.10.3 — all at Connor's call): `FLAG_ROW` from
      `lib/theme.js` on list rows, board cards, section rows, dashboard rows
      and the calendar day sheet; calendar day-cell banners fill with
      `COLORS.flag` and get a ⚑ prefix. The 3px goal strip is kept so the
      goal stays readable. The yellow is a brighter, greener hue than the
      gold accent / G1 color — do not "unify" it with them.
    - A task deferred for **money/capacity is NOT a viability flag** — it is
      still viable. Back-burner = Backlog status + no due date, optionally
      `blockedBy` a G4 funding task. Flags are only for "this task no longer
      leads to its goal"; mixing in deferrals pollutes the MA's reason data.
    - `applyFilters` hides retired tasks unless `retired` is explicitly in
      `statuses` — the one deliberate exception to "empty = unconstrained".
      FilterBar's contract is unchanged (its status chips come from
      `STATUSES`, so Retired appears there for free).
    - A retired parent's live children surface at top level
      (`topLevelTasks`, `SectionDetailView`) so subtasks never vanish.
    - Migration 5 is **guarded** by `PRAGMA table_info(tasks)` because
      `ALTER TABLE ADD COLUMN` is not idempotent (a fresh install's CREATE
      already carries the columns).
    - **Rollout:** an older build's `normalizeTask` drops `flag`/`flagDate`
      and clamps `retired` to `todo`. Install the new APK and do one Push
      from the phone BEFORE flagging/retiring anything via `forge-sync.json`.
    - Known follow-ups (not in v5): `forge-sync-obsidian` keys on
      `completed`, so retired tasks stay open lines in the vault until the
      plugin writes them as Tasks-cancelled (`[-] … ❌ date`); the MA
      Dataview queries must be checked for how they treat `[-]`.

13. **Sync reads are signed in (v0.10.4), so the repo can be private.** The
    file holds personal data; keep it out of public view. Readers and their
    credentials:
    - App: SYNC and PUSH use the on-device `syncToken` (Contents RW).
    - `forge-sync-obsidian` (0.3.0+) and the vault list scripts: a READ-ONLY
      fine-grained token pasted into the Forge Sync plugin settings
      (`.obsidian/plugins/forge-sync/data.json`). That file must never sync
      to Drive or enter any repo.
    - Claude: `tools/claude-publish.mjs` reads `origin/main` with git, so the
      session needs this repo attached (push access to publish).
    A configured token that fails is an error, never a silent fall back to the
    anonymous raw URL. Do not reintroduce an anonymous-only reader.

14. **PUSH merges before it overwrites (v0.10.6).** Until then the app's PUSH
    sent the phone's whole local copy over the file, so any Claude publish since
    the last SYNC (including tombstones) was silently erased. `pushSyncFile`
    now probes the file's sha, reads that exact blob, merges it into the local
    snapshot with the same LWW engine (nothing newer is ever rolled back), and
    PUTs with that sha. A concurrent publish makes GitHub refuse the PUT
    (409/422); it re-reads and retries, 3 attempts, then errors without
    writing. Records that arrived from the remote are returned in `changed`
    and Settings saves them locally, so PUSH also acts as a sync. Do not
    "simplify" this back to blind-overwrite. Builds before v0.10.6 still have
    the old behavior: SYNC before PUSH there.

## forge-sync.json — authoring guide for Claude instances

This file is the Claude ⇄ Forge bridge. The app pulls on launch and via
⟳ SYNC; the phone pushes full snapshots via ⚙ → PUSH.
Once the repo is private, the raw.githubusercontent.com URL stops working
without a token: read the file from an attached clone instead.

Shape:
```json
{ "version": 1, "lastUpdated": "<ISO>", "updatedBy": "Claude",
  "tasks": [ { camelCase fields, "updatedAt": <ms> , "deleted": true? } ],
  "milestones": [ ...same semantics, optional key ] }
```

**The discipline (violating this silently loses Connor's data):**
1. NEVER blind-write the file. Always FETCH the current file first — the
   phone may have pushed since you last looked.
2. Merge your changes INTO it using the same LWW rules (use
   `tools/claude-publish.mjs`, which reuses the repo's tested merge engine).
3. Write the merged result over `forge-sync.json`, commit and push to main.
   A rejected (non-fast-forward) push means the phone pushed meanwhile: reset
   to origin/main and run the publish again. The GitHub Contents API
   (GET sha → PUT) also works where a token is available.
4. Every entry you author gets `updatedAt: Date.now()` at write time. Never
   lower an existing updatedAt. Never omit it.
5. To delete: `{ "id": ..., "updatedAt": <now>, "deleted": true }`.

`tools/claude-publish.mjs` does 1–2 mechanically:
`node tools/claude-publish.mjs my-changes.json --goal G4 > merged-forge-sync.json`
where my-changes.json is `{ "tasks": [...], "milestones": [...] }`.

### Goal-scoped publishing (Dec 18, 2026)

Each goal's Claude project publishes for its own goal only; the Productivity
System Coach project is the admin. Every run must say which:
`--goal G1|G2|G3|G4` or `--admin`. A run is refused, whole (exit 2, nothing on
stdout, nothing merged), if any entry:
- edits, moves or deletes a record belonging to another goal (a record with no
  goal counts as G1, as normalizeTask does), or omits its own `goal` (a missing
  goal would silently become G1);
- changes a milestone's `completed` (manual, decision 3) or deletes a completed one;
- touches runes (not tied to a goal, so `--admin` only);
- has no `updatedAt`, or one not newer than the live record (the merge would
  silently keep the live one), or tombstones an id that does not exist.

Optional per entry: `baseUpdatedAt` = the record's `updatedAt` when you read it.
If the live value differs, the run is refused (stale read). Without it you get a
warning. The output is stamped `updatedBy: "Claude:G4"` (or `"Claude:admin"`);
start the commit message with `[G4]` / `[admin]`.

`--admin` is for repairs from the Coach project, on Connor's word. It skips the
goal and milestone rules, not the hygiene checks. This is a guard rail, not a
lock: do not write `forge-sync.json` by hand around it.
Rules live in `tools/scope-guard.mjs`; tests are section 8 of `npm test`.

### Commentary log (Dec 18, 2026)

A place for dated observations that do not belong in a task's notes field:
evidence, decisions, running commentary, raw material for the annual report.
One **append-only** file per goal, `commentary/G1.jsonl` … `G4.jsonl`. Each goal's
project writes ONLY its own file and may read all four (from the attached clone).
The app never reads it and it never travels in `forge-sync.json`.

```
node tools/claude-log.mjs entries.json --goal G2 > commentary/G2.jsonl
```
(`mkdir -p commentary` the first time. Add `--admin` when the Coach project
writes a goal's log; the entry is stamped `Claude:admin`.) `entries.json` is
`{ "entries": [ { "goal", "date", "text", + optional "ref", "topic", "who", "counts", "corrects" } ] }`:
- `goal`, `date` (a real YYYY-MM-DD, not later than tomorrow) and `text` (up to 2,000
  characters) are required. `ref` must be a live task or milestone id in
  `forge-sync.json`. `counts` is true/false for logs that follow a rule such as
  G2's two-different-months readiness test.
- `id`, `ts` and `by` are set by the tool. An entry that supplies them, or any
  unknown field, is refused. No backdating the stamp, no spoofing the author.
- **Append-only.** The tool emits the old file byte-for-byte plus new lines, and
  proves that before printing. There is no edit and no delete: to fix an entry,
  append a new one with `"corrects": "<the old entry's id>"`. A repeat of an
  existing goal+date+text is refused, so a retried run cannot double up.
- A run is refused, whole (exit 2, nothing on stdout), if any entry is for another
  goal, has a bad or future date, points at a missing ref, corrects an id that
  is not in the log, or repeats an entry. The commit message starts with `[G#]`
  (or `[admin]`). A non-fast-forward push means someone logged meanwhile: reset to
  origin/main and run again.
- Entries can name people (G2's tribe notes do). The repo must stay private
  (decision 13); never copy the log into a public place.

Rules live in `tools/log-guard.mjs`; tests are section 9 of `npm test`.

## Web → native migration (not yet executed)

Connor's real corpus still lives in the web Forge's localStorage. Procedure:
1. Connor, in a browser on the web Forge:
   `copy(localStorage.getItem('forge-pm-tasks-v5'))` → save/paste,
   then same for `forge-pm-milestones-v6`.
2. `node tools/convert-web.mjs tasks.json milestones.json > converted.json`
   (reuses the repo's tested fromWebTask/fromWebMilestone mappers).
3. Feed converted.json through `tools/claude-publish.mjs` and push.
4. Connor taps ⟳ SYNC. Corpus lands. Web Forge then retires (Kappa).

## Notifications (v0.6.0)

Forge notifies on **due dates only** — tasks and milestones — at a configured
time of day with configurable lead days. Deliberately no per-task reminder
offsets: HabitNow owns recurring cadence, The Hearth owns time-of-day events,
Forge owns "this is due".

- `lib/notifySchedule.js` — **pure**, no expo imports, unit-tested (37
  assertions). Owns what fires and when.
- `lib/notifications.js` — expo-notifications glue. Cancel-all + reschedule on
  every refresh so state stays duplicate-free. 48-alarm cap, nearest-first,
  90-day horizon. Channels `forge-tasks` / `forge-milestones`.
- Settings live in the schema-v3 settings table: `notifyEnabled`, `notifyTime`,
  `notifyLead`.
- Refresh is **debounced 2s** off `reload()` in App.js — that's the single
  choke point after every mutation, and a full reschedule is too expensive to
  run per-keystroke.
- Overdue items never fire. Completed/deleted never fire. Blocked tasks DO
  fire, tagged `blocked` in the body — the due date is still real.
- Deps pinned to Hearth's proven versions: `expo-notifications ~0.32.17`,
  `expo-device ~8.0.10`. Android permissions added to app.json.

Not built (deliberately): overdue digest, per-task offsets, snooze.

## Retired fields

- **`level` field: RETIRED by Connor, Dec 11, 2026 (f26_039).** Dead
  pre-reformation residue: nothing reads it, new tasks write 0, and the old
  values (about 183 tasks carry 1–5) are ignored. It is NOT removed from the
  schema or normalizeTask (that would need a schema change and an app build);
  it simply stays inert. Do not give it a job, display it, or filter on it.

## Parked decisions — Connor's, not yours

- **Unbound Time tracker**: RULED Dec 11, 2026 (f26_035): tracking stays in
  the vault. The Weekly Mini §4 computes the threshold from Forge data; no
  tracker is built in the app. Do not design one unprompted.

## Known bugs / remaining Kappa work (ordinary — safe for any model)

- ~~Keyboard clips low text inputs~~ FIXED in v0.5.1. Root cause was
  `behavior={Platform.OS === 'ios' ? 'padding' : undefined}` — `undefined`
  makes KeyboardAvoidingView inert on Android. Fix = `'height'` on Android
  plus enough bodyContent paddingBottom (220) for the deepest input to
  scroll clear. Same fix applied in Hearth v1.7.2.
- Manual reordering (sort_order is stored but no drag UI), section grouping
  in list view, web Forge archival after migration.

## Working rules (hard-won; violating these cost days on Hearth)

- `npx expo install <pkg>` — NEVER plain `npm install <pkg>` for expo-* or
  react-native-* packages. Wrong-version pins caused a week of crashes.
- `npm test` before every push. Babel-parse every changed JS/JSX
  (`@babel/parser`, plugins ['jsx']). Bump app.json version per batch.
- `npm audit fix` is banned — it chases semver past SDK 54's pins.
- Local bundle check when EAS fails opaquely:
  `npx expo export --platform android` shows the real error.
- Push pattern: GitHub Contents API (GET sha → PUT base64). Connor supplies
  a fresh classic PAT per session; any token that appears in chat is
  auto-revoked by GitHub. The app's own sync token is FINE-GRAINED (Forge
  repo only, Contents RW) and lives in the on-device settings table.
- Connor's laptop is Qubes OS. The dom0 thin pool can flip the AppVM
  filesystem to `emergency_ro` mid-operation (`mount | grep xvdb` to
  check). This has corrupted git indexes (`rm .git/index && git reset`),
  emptied object files (`find .git/objects -size 0 -delete`), and written
  0-byte files — an empty package-lock.json broke EAS installs once.
  After ANY EROFS event, verify file sizes before trusting writes.
- Verification cycle: Claude builds + tests in sandbox → pushes via API →
  Connor pulls, `npm test`, `eas build --platform android --profile
  preview`, installs APK, runs the device checklist Claude provides.
