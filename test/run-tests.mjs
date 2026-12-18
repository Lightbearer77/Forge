#!/usr/bin/env node
// ─── Forge test suite ───
// Run with: npm test  (or: node test/run-tests.mjs)
//
// Zero dependencies. lib/*.js use ESM syntax but the package is CJS, so the
// runner stages copies into a temp dir as .mjs (rewriting relative imports)
// and dynamic-imports them. Nothing is written inside the repo.
//
// Three guarded layers:
//   1. Calendar math (inherited verbatim from Hearth, with its guarantees)
//   2. Task model — vocabulary clamping, web-import mapping
//   3. Sync merge — every load-bearing rule of the forge-sync.json protocol

import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, cpSync } from 'fs';
import { execFileSync, spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stage = mkdtempSync(join(tmpdir(), 'forge-test-'));

for (const name of ['constants', 'model', 'sync', 'selectors', 'runeData', 'notifySchedule']) {
  const src = readFileSync(join(root, 'lib', `${name}.js`), 'utf8')
    .replace(/from '\.\/model'/g, "from './model.mjs'")
    .replace(/from '\.\/constants'/g, "from './constants.mjs'");
  writeFileSync(join(stage, `${name}.mjs`), src);
}

const {
  GREEK_MONTHS, gregToGreek, greekToGreg, greekMonthRange, greekMonthDays,
  isLeapYear, fmtGreekLong,
} = await import(pathToFileURL(join(stage, 'constants.mjs')).href);
const { newTask, normalizeTask, fromWebTask, STATUSES, PRIORITIES, GOALS,
  BOARD_STATUSES, STATUS_LABELS, FLAGS, FLAG_LABELS,
  newMilestone, normalizeMilestone, fromWebMilestone,
  newRune, normalizeRune } =
  await import(pathToFileURL(join(stage, 'model.mjs')).href);
const { mergeSyncFile, serializeTasks, SYNC_FILE_VERSION, fetchSyncFile, pushSyncFile, DEFAULT_SYNC_URL } =
  await import(pathToFileURL(join(stage, 'sync.mjs')).href);
const { NU_2026_RUNE_ASSIGNMENTS, RUNE_GLYPHS } =
  await import(pathToFileURL(join(stage, 'runeData.mjs')).href);
const { buildTriggers, parseTime, parseLead, summarize, CHANNELS, MAX_SCHEDULED } =
  await import(pathToFileURL(join(stage, 'notifySchedule.mjs')).href);
const { groupByStatus, isOverdue, tasksByDueDate, dashboardStats, isoWeekTag,
  taskById, isBlocked, childrenOf, subtaskProgress, topLevelTasks,
  milestoneProgress, milestonesByDueDate, sortTasksForList, SORT_MODES,
  buildGoalSections, tasksInSection, milestonesInSection, milestoneSectionId,
  sectionByKey, sectionKey, sectionLabel, UNSORTED_ID,
  matchesSearch, searchTasks,
  DEFAULT_FILTERS, sanitizeFilters, applyFilters, filterCount,
  MS_SORT_MODES, MS_SORT_LABELS, sortMilestonesForList,
  MS_DEFAULT_FILTERS, sanitizeMsFilters, applyMsFilters, msFilterCount,
  unboundTimeWeek, recentWeeksUnbound, dailyCompletions,
  isoWeekRange, UNBOUND_WEEKLY_TARGET,
  isFlagged, isRetired, flagAgeDays } =
  await import(pathToFileURL(join(stage, 'selectors.mjs')).href);

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } };
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// ══ 1. Calendar math (inherited guarantees) ══
for (const year of [2026, 2027, 2028]) {
  const leap = isLeapYear(year);
  const daysInYear = leap ? 366 : 365;

  let planningCount = 0, echoCount = 0;
  const d = new Date(year, 0, 1, 12);
  for (let i = 0; i < daysInYear; i++) {
    const s = iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
    const g = gregToGreek(s);
    ok(g !== null, `${s} maps to null`);
    if (g.isPlanningDay) {
      planningCount++;
      ok(s === `${year}-12-31`, `Planning Day landed on ${s}`);
    } else {
      ok(g.day >= 1 && g.day <= 28, `${s} day out of range: ${g.day}`);
      if (g.isLeapEcho) { echoCount++; ok(s === `${year}-02-29`, `echo on ${s}`); }
      if (!g.isLeapEcho) {
        ok(greekToGreg(g) === s, `roundtrip ${s} -> ${g.monthId} ${g.day} -> ${greekToGreg(g)}`);
      } else {
        ok(greekToGreg(g) === `${year}-02-28`, `echo roundtrip should hit Feb 28, got ${greekToGreg(g)}`);
      }
    }
    d.setDate(d.getDate() + 1);
  }
  ok(planningCount === 1, `${year}: ${planningCount} Planning Days (want exactly 1)`);
  ok(echoCount === (leap ? 1 : 0), `${year}: echo count ${echoCount}`);

  for (const m of GREEK_MONTHS) {
    const r = greekMonthRange(m.id, year);
    ok(r.start === `${year}-${m.start}`, `${year} ${m.name} start ${r.start} != ${m.start}`);
    ok(r.end === `${year}-${m.end}`, `${year} ${m.name} end ${r.end} != ${m.end}`);
    ok(greekMonthDays(m.id, year).length === 28, `${year} ${m.name} day count`);
  }
  ok(greekMonthDays('PLANNING', year).length === 1, `${year} Planning has 1 day`);
  ok(greekMonthRange('PLANNING', year).start === `${year}-12-31`, `${year} Planning range`);
}

ok(gregToGreek('2026-06-21').monthId === 'M07' && gregToGreek('2026-06-21').day === 4, 'solstice 2026 = Eta 4');
ok(gregToGreek('2028-06-21').monthId === 'M07' && gregToGreek('2028-06-21').day === 4, 'solstice 2028 = Eta 4 (perpetual)');
ok(gregToGreek('2028-02-28').day === 3 && gregToGreek('2028-02-29').day === 3, 'Feb 28/29 2028 both Gamma 3');
ok(gregToGreek('2028-12-31').isPlanningDay === true, 'Dec 31 2028 = Planning');
ok(fmtGreekLong('2026-12-31') === 'Planning Day', 'fmtGreekLong planning');
ok(gregToGreek(new Date(2026, 5, 21, 0, 30)).day === 4, 'Date input 00:30 local = Eta 4 (DST-safe)');

// ══ 2. Task model ══
const t = newTask({ name: 'Test' });
ok(t.id.startsWith('t_'), 'newTask id prefix');
ok(t.status === 'todo' && t.priority === 'Mid' && t.goal === 'G1', 'newTask defaults');
ok(t.updatedAt > 0 && t.createdAt > 0, 'newTask timestamps');
ok(Array.isArray(t.blockedBy) && t.blockedBy.length === 0, 'newTask blockedBy');

ok(normalizeTask(null) === null, 'normalize null');
ok(normalizeTask({}) === null, 'normalize no id');
const norm = normalizeTask({ id: 'x', name: '  Trim me  ', status: 'doing', priority: 'URGENT', goal: 'G9', blockedBy: 'nope', level: '3' });
ok(norm.name === 'Trim me', 'normalize trims name');
ok(norm.status === 'todo', `invalid status clamped: ${norm.status}`);
ok(norm.priority === 'Mid', 'invalid priority clamped');
ok(norm.goal === 'G1', 'invalid goal clamped');
ok(Array.isArray(norm.blockedBy) && norm.blockedBy.length === 0, 'non-array blockedBy -> []');
ok(norm.level === 3, 'level coerced to number');

const done = normalizeTask({ id: 'y', name: 'Done', status: 'done', completedAt: '2026-07-10' });
ok(done.completed === true && done.completedAt === '2026-07-10', 'status done -> completed');
const undone = normalizeTask({ id: 'z', name: 'Open', status: 'todo', completed: true, completedAt: '2026-07-10' });
ok(undone.completed === false && undone.completedAt === '', 'status authoritative over completed flag');

const web = fromWebTask({
  id: 'w1', name: 'Web task', goal: 'G2', priority: 'High', status: 'done',
  level: 2, month: 'M04', week: 'W14', start: '2026-01-05', due: '2026-01-20',
  section: 'S', parentId: 'p', blockedBy: ['b1'], milestone: true,
  recurrence: 'none', completed: true, completedDate: '2026-01-19', notes: 'n',
});
ok(web.startDate === '2026-01-05' && web.dueDate === '2026-01-20', 'web start/due mapped');
ok(web.completedAt === '2026-01-19' && web.completed === true, 'web completedDate mapped');
ok(web.level === 2 && web.milestone === true && web.blockedBy[0] === 'b1', 'web inert fields carried');
ok(web.updatedAt > 0 && web.createdAt > 0, 'web import stamped with timestamps');

// ══ 3. Sync merge — the protocol's load-bearing rules ══
const mk = (id, updatedAt, extra = {}) =>
  normalizeTask({ id, name: `Task ${id}`, updatedAt, createdAt: 1, ...extra });

// insert
let res = mergeSyncFile([], { version: 1, tasks: [{ id: 'a', name: 'A', updatedAt: 100 }] });
ok(res.report.inserted === 1 && res.merged.length === 1, 'merge: insert new');
ok(res.changed.length === 1 && res.changed[0].id === 'a', 'merge: insert in changed');

// remote newer wins
res = mergeSyncFile([mk('a', 100)], { tasks: [{ id: 'a', name: 'Newer', updatedAt: 200 }] });
ok(res.report.updated === 1 && res.merged[0].name === 'Newer', 'merge: remote newer wins');

// local newer wins
res = mergeSyncFile([mk('a', 300, { name: 'Local' })], { tasks: [{ id: 'a', name: 'Stale', updatedAt: 200 }] });
ok(res.report.localWon === 1 && res.merged[0].name === 'Local', 'merge: local newer wins');
ok(res.changed.length === 0, 'merge: localWon not in changed');

// tie keeps local (no churn)
res = mergeSyncFile([mk('a', 200, { name: 'Local' })], { tasks: [{ id: 'a', name: 'Tie', updatedAt: 200 }] });
ok(res.report.localWon === 1 && res.merged[0].name === 'Local', 'merge: tie keeps local');

// newer tombstone kills live
res = mergeSyncFile([mk('a', 100)], { tasks: [{ id: 'a', updatedAt: 200, deleted: true }] });
ok(res.report.deletedApplied === 1 && res.merged[0].deleted === true, 'merge: tombstone kills live');

// newer live resurrects tombstone
res = mergeSyncFile([mk('a', 100, { deleted: true })], { tasks: [{ id: 'a', name: 'Back', updatedAt: 200 }] });
ok(res.report.updated === 1 && res.merged[0].deleted === false, 'merge: live resurrects tombstone');

// older live does NOT resurrect newer tombstone
res = mergeSyncFile([mk('a', 300, { deleted: true })], { tasks: [{ id: 'a', name: 'Zombie', updatedAt: 200 }] });
ok(res.report.localWon === 1 && res.merged[0].deleted === true, 'merge: stale live cannot resurrect');

// tombstone for unknown id persists
res = mergeSyncFile([], { tasks: [{ id: 'ghost', updatedAt: 100, deleted: true }] });
ok(res.report.deletedApplied === 1 && res.merged[0].deleted === true, 'merge: unknown tombstone stored');

// absence = no opinion
res = mergeSyncFile([mk('a', 100), mk('b', 100)], { tasks: [{ id: 'a', name: 'A2', updatedAt: 200 }] });
ok(res.merged.length === 2 && res.merged.find(x => x.id === 'b').name === 'Task b', 'merge: absent local kept');
ok(res.changed.length === 1, 'merge: only touched tasks in changed');

// malformed skipped
res = mergeSyncFile([], { tasks: [{ name: 'no id', updatedAt: 1 }, { id: 'ok1', name: 'Fine', updatedAt: 1 }] });
ok(res.report.skipped === 1 && res.report.inserted === 1, 'merge: malformed (no id) skipped');

// live entry with empty name skipped; tombstone without name allowed
res = mergeSyncFile([], { tasks: [{ id: 'e1', name: '   ', updatedAt: 1 }, { id: 'e2', updatedAt: 1, deleted: true }] });
ok(res.report.skipped === 1 && res.report.deletedApplied === 1, 'merge: nameless live skipped, nameless tombstone ok');

// vocab normalized on the way in
res = mergeSyncFile([], { tasks: [{ id: 'v', name: 'V', status: 'doing', priority: 'X', goal: 'G7', updatedAt: 1 }] });
ok(res.merged[0].status === 'todo' && res.merged[0].priority === 'Mid' && res.merged[0].goal === 'G1', 'merge: vocab clamped');

// empty / missing file shapes
res = mergeSyncFile([mk('a', 100)], null);
ok(res.merged.length === 1 && res.report.total === 0, 'merge: null file is a no-op');
res = mergeSyncFile([mk('a', 100)], { version: 1, tasks: [] });
ok(res.merged.length === 1 && res.report.total === 0, 'merge: empty tasks is a no-op');

// serialize shape
const ser = serializeTasks([mk('a', 100)], 'Claude');
ok(ser.version === SYNC_FILE_VERSION && ser.updatedBy === 'Claude' && ser.tasks.length === 1, 'serialize shape');
ok(typeof ser.lastUpdated === 'string' && ser.lastUpdated.includes('T'), 'serialize timestamp');

// idempotence: merging a serialization of the merged state changes nothing
const state = mergeSyncFile([], { tasks: [{ id: 'a', name: 'A', updatedAt: 100 }, { id: 'b', name: 'B', updatedAt: 100 }] }).merged;
res = mergeSyncFile(state, serializeTasks(state));
ok(res.changed.length === 0 && res.report.localWon === 2, 'merge: idempotent on own snapshot');

// vocab sanity for UI layers
ok(STATUSES.length === 5 && PRIORITIES.length === 3 && GOALS.length === 4, 'vocab sizes');

// ══ 4. Selectors ══
const st = (id, status, extra = {}) => normalizeTask({ id, name: id, status, updatedAt: 1, ...extra });

const grouped = groupByStatus([st('a','todo'), st('b','done'), st('c','in-progress'), st('d','todo')]);
ok(grouped.todo.length === 2 && grouped.done.length === 1 && grouped['in-progress'].length === 1, 'groupByStatus buckets');
ok(Array.isArray(grouped.backlog) && grouped.backlog.length === 0, 'groupByStatus empty lane present');

ok(isOverdue(st('x','todo',{dueDate:'2026-07-10'}), '2026-07-12') === true, 'overdue past-due open');
ok(isOverdue(st('x','done',{dueDate:'2026-07-10'}), '2026-07-12') === false, 'done never overdue');
ok(isOverdue(st('x','todo'), '2026-07-12') === false, 'no due -> not overdue');
ok(isOverdue(st('x','todo',{dueDate:'2026-07-12'}), '2026-07-12') === false, 'due today not overdue');

const days3 = ['2026-07-11','2026-07-12','2026-07-13'];
const dmap = tasksByDueDate([st('a','todo',{dueDate:'2026-07-12'}), st('b','todo',{dueDate:'2026-07-20'}), st('c','todo')], days3);
ok(dmap['2026-07-12'].length === 1 && dmap['2026-07-11'].length === 0, 'tasksByDueDate maps only in-range dues');

// Dashboard: today = Eta 25 (2026-07-12); Eta = Jun 18 – Jul 15
const dtasks = [
  st('a','todo',        {goal:'G1', dueDate:'2026-07-10'}),                 // overdue
  st('b','in-progress', {goal:'G1', dueDate:'2026-07-14'}),                 // due soon
  st('c','done',        {goal:'G2', completedAt:'2026-07-01'}),             // done this Greek month
  st('d','done',        {goal:'G2', completedAt:'2026-06-01'}),             // done LAST month (Zeta)
  st('e','todo',        {goal:'G3'}),                                       // open, dateless
  st('f','backlog',     {goal:'G1', dueDate:'2026-07-30'}),                 // open, beyond soon window
];
const ds = dashboardStats(dtasks, '2026-07-12');
ok(ds.open === 4, `dash open: ${ds.open}`);
ok(ds.inProgress === 1, 'dash inProgress');
ok(ds.doneThisMonth === 1, `dash doneThisMonth: ${ds.doneThisMonth}`);
ok(ds.overdue.length === 1 && ds.overdue[0].id === 'a', 'dash overdue list');
ok(ds.dueSoon.length === 1 && ds.dueSoon[0].id === 'b', `dash dueSoon: ${ds.dueSoon.map(t=>t.id)}`);
ok(ds.byGoal.G1.open === 3 && ds.byGoal.G2.doneThisMonth === 1 && ds.byGoal.G3.open === 1, 'dash byGoal');

const ds2 = dashboardStats([st('p','todo',{dueDate:'2026-07-01'}), st('q','todo',{dueDate:'2026-06-20'})], '2026-07-12');
ok(ds2.overdue.map(t=>t.id).join(',') === 'q,p', 'overdue sorted oldest first');

ok(isoWeekTag('2026-01-01') === 'W01', `W tag Jan1: ${isoWeekTag('2026-01-01')}`);
ok(isoWeekTag('2026-07-12') === 'W28', `W tag Jul12 Sun: ${isoWeekTag('2026-07-12')}`);
ok(isoWeekTag('2026-07-13') === 'W29', `W tag Jul13 Mon: ${isoWeekTag('2026-07-13')}`);
ok(isoWeekTag('2026-12-28') === 'W53', `W tag Dec28 (53-week year): ${isoWeekTag('2026-12-28')}`);
ok(isoWeekTag('2027-01-04') === 'W01', `W tag 2027 W1 start: ${isoWeekTag('2027-01-04')}`);

// ── List view sorting ──
ok(SORT_MODES.length === 4 && SORT_MODES.includes('due') && SORT_MODES.includes('manual'), 'SORT_MODES shape');

const sTask = (id, extra = {}) => normalizeTask({ id, name: id, updatedAt: 1, createdAt: 1, ...extra });
const dueSet = [
  sTask('nodate1'),
  sTask('late',  { dueDate: '2026-08-01' }),
  sTask('early', { dueDate: '2026-07-10' }),
  sTask('mid',   { dueDate: '2026-07-20' }),
  sTask('nodate2'),
];
const byDue = sortTasksForList(dueSet, 'due');
ok(byDue.map(t => t.id).slice(0, 3).join(',') === 'early,mid,late', `due ascending: ${byDue.map(t=>t.id)}`);
ok(byDue.slice(3).every(t => !t.dueDate), 'undated tasks sort after all dated ones');
ok(dueSet[0].dueDate === '' && dueSet[1].dueDate === '2026-08-01', 'sortTasksForList does not mutate input order');

const goalSet = [
  sTask('a', { goal: 'G3', sortOrder: 0 }),
  sTask('b', { goal: 'G1', sortOrder: 1 }),
  sTask('c', { goal: 'G4', sortOrder: 0 }),
  sTask('d', { goal: 'G2', sortOrder: 0 }),
];
ok(sortTasksForList(goalSet, 'goal').map(t => t.goal).join(',') === 'G1,G2,G3,G4', 'goal mode orders G1..G4');

const statusSet = [
  sTask('a', { status: 'done' }),
  sTask('b', { status: 'backlog' }),
  sTask('c', { status: 'in-progress' }),
  sTask('d', { status: 'todo' }),
];
ok(sortTasksForList(statusSet, 'status').map(t => t.status).join(',') === 'in-progress,todo,backlog,done',
   'status mode: in-progress first, done last');

const manualSet = [
  sTask('a', { sortOrder: 2, createdAt: 1 }),
  sTask('b', { sortOrder: 0, createdAt: 5 }),
  sTask('c', { sortOrder: 0, createdAt: 2 }),
];
ok(sortTasksForList(manualSet, 'manual').map(t => t.id).join(',') === 'c,b,a',
   'manual mode: sortOrder then createdAt tiebreak');

// every mode falls through to the manual tiebreak on a full tie
const tieSet = [
  sTask('a', { sortOrder: 1, createdAt: 1, dueDate: '2026-07-10', goal: 'G1', status: 'todo' }),
  sTask('b', { sortOrder: 0, createdAt: 1, dueDate: '2026-07-10', goal: 'G1', status: 'todo' }),
];
for (const mode of SORT_MODES) {
  ok(sortTasksForList(tieSet, mode).map(t => t.id).join(',') === 'b,a', `${mode} mode ties break on sortOrder`);
}


// ── Sections (Asana model: goal = project, section = section) ──
const pT = (id, section, extra = {}) =>
  normalizeTask({ id, name: id, section, updatedAt: 1, createdAt: 1, ...extra });

ok(sectionLabel('') === 'Unsorted' && sectionLabel('Home Server') === 'Home Server', 'sectionLabel');
ok(UNSORTED_ID === '', 'UNSORTED_ID is the empty section');
ok(sectionKey('G1', 'Home Server') === 'G1::Home Server', 'sectionKey composes goal+section');
ok(sectionKey('G1', '') === 'G1::', 'sectionKey handles unsorted');

const secTasks = [
  pT('a', 'Home Server', { goal: 'G1', status: 'done',  dueDate: '2026-07-01' }),
  pT('b', 'Home Server', { goal: 'G1', status: 'todo',  dueDate: '2026-07-01' }), // overdue
  pT('c', 'Home Server', { goal: 'G3', status: 'in-progress' }),                  // same NAME, different goal — distinct node
  pT('d', 'Health',      { goal: 'G3', status: 'todo' }),
  pT('e', '',            { goal: 'G4', status: 'todo' }),                         // unsorted
];
const secMs = [
  normalizeMilestone({ id: 'm1', name: 'M1', goal: 'G1', taskIds: ['a', 'b'], completed: true,  updatedAt: 1 }),
  normalizeMilestone({ id: 'm2', name: 'M2', goal: 'G3', taskIds: ['d'],      completed: false, updatedAt: 1 }),
  normalizeMilestone({ id: 'm3', name: 'M3', goal: 'G1', taskIds: [],         completed: false, updatedAt: 1 }),
  normalizeMilestone({ id: 'm4', name: 'M4', goal: 'G1', taskIds: ['ghost'],  completed: false, updatedAt: 1 }),
  // linked task exists but under a DIFFERENT goal than the milestone — must not count
  normalizeMilestone({ id: 'm5', name: 'M5', goal: 'G2', taskIds: ['a'],      completed: false, updatedAt: 1 }),
];

const tree = buildGoalSections(secTasks, secMs, '2026-07-12');
ok(tree.length === 4, `all four goals present, got ${tree.length}`);
ok(tree.map(g => g.goal).join(',') === 'G1,G2,G3,G4', 'goals in G1..G4 order');

const g1 = tree.find(g => g.goal === 'G1');
const g2 = tree.find(g => g.goal === 'G2');
const g3 = tree.find(g => g.goal === 'G3');
ok(g1.sections.length === 1, `G1 has one section, got ${g1.sections.length}`);
ok(g2.sections.length === 0, 'G2 has zero sections but the goal node still exists');
ok(g3.sections.length === 2, `G3 has two sections (Home Server + Health), got ${g3.sections.length}`);

const g1hs = g1.sections.find(s => s.id === sectionKey('G1', 'Home Server'));
ok(g1hs.total === 2 && g1hs.done === 1 && g1hs.open === 1, `G1 Home Server counts: ${JSON.stringify(g1hs)}`);
ok(g1hs.overdue === 1, 'open + past-due task (b) counts as overdue; done task (a) does not');
ok(Math.abs(g1hs.progress - 0.5) < 1e-9, 'progress = done/total');

const g3hs = g3.sections.find(s => s.id === sectionKey('G3', 'Home Server'));
ok(g3hs.total === 1 && g3hs.inProgress === 1, 'same-named section under G3 is a separate node from G1\u2019s');
ok(g3hs !== g1hs, 'G1::Home Server and G3::Home Server are distinct objects');

ok(g1.open === g1.sections.reduce((a, s) => a + s.open, 0), 'goal.open sums its sections');

const g4 = tree.find(g => g.goal === 'G4');
ok(g4.sections.length === 1 && g4.sections[0].section === UNSORTED_ID, 'unfiled G4 task collects under Unsorted');
ok(g4.sections[0].name === 'Unsorted', 'Unsorted section labeled correctly');

// sort order: alphabetical, Unsorted always last regardless of name
const alphaTasks = [
  pT('x', 'Zebra',  { goal: 'G1' }), pT('y', 'Alpha', { goal: 'G1' }), pT('z', '', { goal: 'G1' }),
];
const alphaTree = buildGoalSections(alphaTasks, [], '2026-07-12');
const alphaG1 = alphaTree.find(g => g.goal === 'G1');
ok(alphaG1.sections.map(s => s.name).join(',') === 'Alpha,Zebra,Unsorted', 'alphabetical with Unsorted pinned last');

// tombstones excluded
const withDead = buildGoalSections([...secTasks, pT('zz', 'Home Server', { goal: 'G1', deleted: true })], [], '2026-07-12');
const withDeadHs = withDead.find(g => g.goal === 'G1').sections.find(s => s.section === 'Home Server');
ok(withDeadHs.total === 2, 'tombstoned tasks excluded from counts');

// milestone -> section derivation, scoped to the milestone's own goal
ok(g1hs.msTotal === 1 && g1hs.msDone === 1, 'milestone m1 (goal G1) derives onto G1::Home Server via linked tasks');
ok(g3.sections.find(s => s.section === 'Health').msTotal === 1, 'milestone m2 (goal G3) derives onto G3::Health');
ok(g1.sections.every(s => s.msTotal === (s.section === 'Home Server' ? 1 : 0)), 'm3 (no links) and m4 (stale link) contribute nothing');
ok(g2.sections.length === 0, 'm5 targets G2 but its only linked task (a) is goal G1, so it derives nothing and G2 stays empty');

const byIdForMs = taskById(secTasks);
ok(milestoneSectionId(secMs[0], byIdForMs) === 'Home Server', 'milestoneSectionId direct check');
ok(milestoneSectionId(secMs[2], byIdForMs) === null, 'no links -> null, not Unsorted');
ok(milestoneSectionId(secMs[3], byIdForMs) === null, 'only stale links -> null');
ok(milestoneSectionId(secMs[4], byIdForMs) === null, 'linked task exists but wrong goal -> null');

const splitMs = normalizeMilestone({ id: 'm6', name: 'M6', goal: 'G1', taskIds: ['a', 'b'], updatedAt: 1 });
ok(milestoneSectionId(splitMs, byIdForMs) === 'Home Server', 'split milestone goes to most-linked section within its goal');

// membership helpers
ok(tasksInSection(secTasks, 'G1', 'Home Server').map(t => t.id).join(',') === 'a,b', 'tasksInSection scoped by goal');
ok(tasksInSection(secTasks, 'G3', 'Home Server').map(t => t.id).join(',') === 'c', 'tasksInSection: same name, different goal, different result');
ok(tasksInSection(secTasks, 'G4', '').map(t => t.id).join(',') === 'e', 'tasksInSection unsorted');
ok(milestonesInSection(secMs, secTasks, 'G1', 'Home Server').map(m => m.id).join(',') === 'm1', 'milestonesInSection');
ok(milestonesInSection(secMs, secTasks, 'G2', '').length === 0, 'wrong-goal milestone does not leak into Unsorted');

// lookup by key
ok(sectionByKey(secTasks, secMs, '2026-07-12', sectionKey('G1', 'Home Server')).total === 2, 'sectionByKey finds the node');
ok(sectionByKey(secTasks, secMs, '2026-07-12', 'G1::Nonexistent') === null, 'sectionByKey returns null for a missing node');

// every live task lands in exactly one node — nothing silently vanishes
const totalInTree = tree.reduce((a, g) => a + g.sections.reduce((b, s) => b + s.total, 0), 0);
ok(totalInTree === secTasks.length, 'task coverage is total across the whole tree');

// empty inputs are safe
const emptyTree = buildGoalSections([], []);
ok(emptyTree.length === 4 && emptyTree.every(g => g.sections.length === 0 && g.open === 0), 'no tasks -> four empty goal nodes, no throw');


// ── Search ──
const sT = (id, name, extra = {}) =>
  normalizeTask({ id, name, updatedAt: 1, createdAt: 1, ...extra });

const searchSet = [
  sT('a', 'Confirm HSA at IRS limit', { section: 'Financial & Legal' }),
  sT('b', 'Home server chain audit',  { section: 'Home Server', notes: 'check the HSA cable too' }),
  sT('c', 'Review protective order',  { section: 'Longhouse & Tribe' }),
  sT('d', 'Deleted HSA task',         { section: 'Financial & Legal', deleted: true }),
];

ok(matchesSearch(searchSet[0], 'hsa') === true, 'matchesSearch case-insensitive on name');
ok(matchesSearch(searchSet[0], 'HSA') === true, 'matchesSearch case-insensitive query');
ok(matchesSearch(searchSet[1], 'hsa') === true, 'matchesSearch matches notes too');
ok(matchesSearch(searchSet[2], 'hsa') === false, 'matchesSearch: no match returns false');
ok(matchesSearch(searchSet[0], '  ') === true, 'matchesSearch: blank/whitespace query matches everything');
ok(matchesSearch(searchSet[0], '') === true, 'matchesSearch: empty query matches everything');

const hits = searchTasks(searchSet, 'hsa');
ok(hits.map(t => t.id).join(',') === 'a,b', `searchTasks name+notes match, tombstone excluded: ${hits.map(t=>t.id)}`);
ok(searchTasks(searchSet, 'HSA').map(t => t.id).join(',') === 'a,b', 'searchTasks case-insensitive');
ok(matchesSearch({ id: 'f26_261', name: 'x' }, 'F26_261'), 'matchesSearch: full task code');
ok(matchesSearch({ id: 'f26_261', name: 'x' }, 'f26_26'), 'matchesSearch: partial underscore code');
ok(matchesSearch({ id: 'a12', name: 'x' }, 'a12'), 'matchesSearch: short code exact');
ok(!matchesSearch({ id: 'a12', name: 'x' }, 'a1'), 'matchesSearch: short code is not prefix-matched');
ok(!matchesSearch({ id: 'f26_261', name: 'x' }, '261'), 'matchesSearch: bare number does not match id');
ok(searchTasks(searchSet, 'nonexistentxyz').length === 0, 'searchTasks: no matches -> empty array');
ok(searchTasks(searchSet, '').length === 3, 'searchTasks: empty query -> all live tasks, tombstones excluded');
ok(searchTasks(searchSet, '   ').length === 3, 'searchTasks: whitespace-only query -> all live tasks');

// section field is searchable — finding a project by name finds its tasks
ok(searchTasks(searchSet, 'Longhouse').map(t => t.id).join(',') === 'c', 'searchTasks matches section field');

// subtasks are searchable even though the unfiltered List view only shows
// top-level tasks — search must not be scoped to topLevelTasks
const withSub = [
  sT('parent', 'Home server build'),
  normalizeTask({ id: 'child', name: 'Order DDR5 RAM', parentId: 'parent', updatedAt: 1, createdAt: 1 }),
];
ok(searchTasks(withSub, 'DDR5').map(t => t.id).join(',') === 'child', 'searchTasks reaches subtasks, not just top-level');

// searchTasks composes with sortTasksForList exactly like the List view does
const composed = sortTasksForList(searchTasks(searchSet, 'hsa'), 'goal');
ok(composed.length === 2, 'search + sort composes cleanly');

// ══ 4b. Filters (List view + SectionDetailView, shared shape) ══

// --- sanitizeFilters: defensive against malformed input ---
ok(JSON.stringify(sanitizeFilters(null)) === JSON.stringify(DEFAULT_FILTERS),
  'sanitizeFilters(null) -> defaults');
ok(JSON.stringify(sanitizeFilters(undefined)) === JSON.stringify(DEFAULT_FILTERS),
  'sanitizeFilters(undefined) -> defaults');
ok(JSON.stringify(sanitizeFilters('not an object')) === JSON.stringify(DEFAULT_FILTERS),
  'sanitizeFilters(string) -> defaults');
ok(JSON.stringify(sanitizeFilters([])) === JSON.stringify(DEFAULT_FILTERS),
  'sanitizeFilters(array) -> defaults (array has no goals/statuses/priorities keys)');
ok(JSON.stringify(sanitizeFilters({})) === JSON.stringify(DEFAULT_FILTERS),
  'sanitizeFilters({}) -> defaults for every missing key');

const unknownVocab = sanitizeFilters({
  goals: ['G1', 'G9', 'G1'], statuses: ['todo', 'bogus'], priorities: ['High', 'Extreme'],
});
ok(unknownVocab.goals.join(',') === 'G1', 'sanitizeFilters drops unknown goal + dedupes');
ok(unknownVocab.statuses.join(',') === 'todo', 'sanitizeFilters drops unknown status');
ok(unknownVocab.priorities.join(',') === 'High', 'sanitizeFilters drops unknown priority');

ok(sanitizeFilters({ hideCompleted: 1 }).hideCompleted === true, 'sanitizeFilters coerces truthy hideCompleted');
ok(sanitizeFilters({ hideCompleted: 0 }).hideCompleted === false, 'sanitizeFilters coerces falsy hideCompleted');
ok(sanitizeFilters({ hideCompleted: 'yes' }).hideCompleted === true, 'sanitizeFilters coerces truthy string hideCompleted');
ok(sanitizeFilters({ hideCompleted: '' }).hideCompleted === false, 'sanitizeFilters coerces falsy string hideCompleted');

// --- applyFilters: fixture set spanning goal/status/priority/deleted ---
const fT = (id, extra = {}) =>
  normalizeTask({ id, name: `task-${id}`, updatedAt: 1, createdAt: 1, ...extra });

const filterSet = [
  fT('a', { goal: 'G1', status: 'todo',        priority: 'High' }),
  fT('b', { goal: 'G2', status: 'in-progress', priority: 'Mid' }),
  fT('c', { goal: 'G3', status: 'done',        priority: 'Low' }),
  fT('d', { goal: 'G4', status: 'backlog',     priority: 'High' }),
  fT('e', { goal: 'G1', status: 'done',        priority: 'Low', deleted: true }),
];

ok(applyFilters(filterSet, DEFAULT_FILTERS).length === 4,
  'applyFilters: default/empty filters = identity (tombstone still excluded)');
ok(applyFilters(filterSet, null).length === 4,
  'applyFilters: null filters treated as defaults, not a crash');

ok(applyFilters(filterSet, { hideCompleted: true }).map(t => t.id).join(',') === 'a,b,d',
  'applyFilters: hideCompleted drops status=done, tombstone stays excluded');

ok(applyFilters(filterSet, { goals: ['G1', 'G3'] }).map(t => t.id).join(',') === 'a,c',
  'applyFilters: goals dimension in isolation');
ok(applyFilters(filterSet, { statuses: ['todo', 'backlog'] }).map(t => t.id).join(',') === 'a,d',
  'applyFilters: statuses dimension in isolation');
ok(applyFilters(filterSet, { priorities: ['High'] }).map(t => t.id).join(',') === 'a,d',
  'applyFilters: priorities dimension in isolation');

// AND composition across two dimensions
ok(applyFilters(filterSet, { goals: ['G1', 'G4'], priorities: ['High'] }).map(t => t.id).join(',') === 'a,d',
  'applyFilters: two-dimension AND composition');

// AND composition across three dimensions
ok(applyFilters(filterSet, { goals: ['G1', 'G2', 'G4'], statuses: ['todo', 'backlog'], priorities: ['High'] })
  .map(t => t.id).join(',') === 'a,d',
  'applyFilters: three-dimension AND composition');

// Intended empty-result case: hideCompleted + statuses:['done'] is a real,
// non-error contradiction — strict AND, not "smart" conflict resolution.
ok(applyFilters(filterSet, { hideCompleted: true, statuses: ['done'] }).length === 0,
  'applyFilters: hideCompleted + statuses:["done"] correctly yields zero results');

// Non-mutation
const beforeSnapshot = JSON.stringify(filterSet);
applyFilters(filterSet, { hideCompleted: true, goals: ['G1'] });
ok(JSON.stringify(filterSet) === beforeSnapshot, 'applyFilters does not mutate its input array');

// --- filterCount: active dimensions, not active values ---
ok(filterCount(DEFAULT_FILTERS) === 0, 'filterCount: defaults = 0');
ok(filterCount({ hideCompleted: true }) === 1, 'filterCount: hideCompleted alone = 1');
ok(filterCount({ goals: ['G1', 'G2', 'G3'] }) === 1,
  'filterCount: multi-value single dimension still counts as 1');
ok(filterCount({ hideCompleted: true, goals: ['G1'], statuses: ['done'], priorities: ['High'] }) === 4,
  'filterCount: four dimensions active = 4');
ok(filterCount({ hideCompleted: true, hideFlagged: true, goals: ['G1'], statuses: ['done'], priorities: ['High'] }) === 5,
  'filterCount: all five dimensions active = 5');

// --- Pipeline order: filter(search(x)) must equal search(filter(x)) in
// membership — a regression guard for anyone reordering the App.js chain.
const pipelineSet = [
  fT('p1', { goal: 'G1', status: 'todo', name: 'Confirm HSA transfer' }),
  fT('p2', { goal: 'G1', status: 'done', name: 'Confirm HSA closure' }),
  fT('p3', { goal: 'G2', status: 'todo', name: 'Unrelated HSA note' }),
];
const filterThenSearch = searchTasks(applyFilters(pipelineSet, { goals: ['G1'] }), 'hsa');
const searchThenFilter = applyFilters(searchTasks(pipelineSet, 'hsa'), { goals: ['G1'] });
ok(
  filterThenSearch.map(t => t.id).sort().join(',') === searchThenFilter.map(t => t.id).sort().join(','),
  'filter+search commute on membership regardless of order'
);

// ══ 4b-ms. Dashboard milestone sorting & filters ══
const sMs = (id, extra = {}) => normalizeMilestone({ id, name: id, updatedAt: 1, createdAt: 1, ...extra });

// --- sortMilestonesForList ---
ok(MS_SORT_MODES.length === 3 && MS_SORT_MODES.includes('due') && MS_SORT_MODES.includes('manual'),
  'MS_SORT_MODES shape');

const msDueSet = [
  sMs('nodate1'),
  sMs('late',  { dueDate: '2026-08-01' }),
  sMs('early', { dueDate: '2026-07-10' }),
  sMs('mid',   { dueDate: '2026-07-20' }),
];
const msByDue = sortMilestonesForList(msDueSet, 'due');
ok(msByDue.map(m => m.id).slice(0, 3).join(',') === 'early,mid,late', `ms due ascending: ${msByDue.map(m=>m.id)}`);
ok(msByDue.slice(3).every(m => !m.dueDate), 'undated milestones sort after all dated ones');
ok(msDueSet[0].dueDate === '' && msDueSet[1].dueDate === '2026-08-01', 'sortMilestonesForList does not mutate input order');

const msGoalSet = [
  sMs('a', { goal: 'G3', sortOrder: 0 }),
  sMs('b', { goal: 'G1', sortOrder: 1 }),
  sMs('c', { goal: 'G4', sortOrder: 0 }),
  sMs('d', { goal: 'G2', sortOrder: 0 }),
];
ok(sortMilestonesForList(msGoalSet, 'goal').map(m => m.goal).join(',') === 'G1,G2,G3,G4',
  'ms goal mode orders G1..G4');

const msManualSet = [
  sMs('a', { sortOrder: 2, createdAt: 1 }),
  sMs('b', { sortOrder: 0, createdAt: 5 }),
  sMs('c', { sortOrder: 0, createdAt: 2 }),
];
ok(sortMilestonesForList(msManualSet, 'manual').map(m => m.id).join(',') === 'c,b,a',
  'ms manual mode: sortOrder then createdAt tiebreak');

for (const mode of MS_SORT_MODES) {
  const msTieSet = [
    sMs('a', { sortOrder: 1, createdAt: 1, dueDate: '2026-07-10', goal: 'G1' }),
    sMs('b', { sortOrder: 0, createdAt: 1, dueDate: '2026-07-10', goal: 'G1' }),
  ];
  ok(sortMilestonesForList(msTieSet, mode).map(m => m.id).join(',') === 'b,a', `ms ${mode} mode ties break on sortOrder`);
}

// --- sanitizeMsFilters: defensive against malformed input ---
ok(JSON.stringify(sanitizeMsFilters(null)) === JSON.stringify(MS_DEFAULT_FILTERS),
  'sanitizeMsFilters(null) -> defaults');
ok(JSON.stringify(sanitizeMsFilters(undefined)) === JSON.stringify(MS_DEFAULT_FILTERS),
  'sanitizeMsFilters(undefined) -> defaults');
ok(JSON.stringify(sanitizeMsFilters({})) === JSON.stringify(MS_DEFAULT_FILTERS),
  'sanitizeMsFilters({}) -> defaults for every missing key');
ok(MS_DEFAULT_FILTERS.hideCompleted === false,
  'MS_DEFAULT_FILTERS.hideCompleted defaults to false — completed milestones are visible out of the box');

const msUnknownVocab = sanitizeMsFilters({ goals: ['G1', 'G9', 'G1'] });
ok(msUnknownVocab.goals.join(',') === 'G1', 'sanitizeMsFilters drops unknown goal + dedupes');
ok(sanitizeMsFilters({ hideCompleted: 1 }).hideCompleted === true, 'sanitizeMsFilters coerces truthy hideCompleted');

// --- applyMsFilters: fixture set spanning goal/completed/deleted ---
const msFilterSet = [
  sMs('a', { goal: 'G1', completed: false }),
  sMs('b', { goal: 'G2', completed: true }),
  sMs('c', { goal: 'G3', completed: false }),
  sMs('d', { goal: 'G4', completed: true }),
  sMs('e', { goal: 'G1', completed: true, deleted: true }),
];

ok(applyMsFilters(msFilterSet, MS_DEFAULT_FILTERS).length === 4,
  'applyMsFilters: default/empty filters = identity, tombstone excluded — this is the actual dashboard fix, ' +
  'completed milestones (b, d) are included by default');
ok(applyMsFilters(msFilterSet, null).length === 4,
  'applyMsFilters: null filters treated as defaults, not a crash');

ok(applyMsFilters(msFilterSet, { hideCompleted: true }).map(m => m.id).join(',') === 'a,c',
  'applyMsFilters: hideCompleted drops completed=true, tombstone stays excluded');
ok(applyMsFilters(msFilterSet, { goals: ['G1', 'G3'] }).map(m => m.id).join(',') === 'a,c',
  'applyMsFilters: goals dimension in isolation');
ok(applyMsFilters(msFilterSet, { hideCompleted: true, goals: ['G2', 'G4'] }).length === 0,
  'applyMsFilters: two-dimension AND composition can legitimately yield zero results');

const msBeforeSnapshot = JSON.stringify(msFilterSet);
applyMsFilters(msFilterSet, { hideCompleted: true, goals: ['G1'] });
ok(JSON.stringify(msFilterSet) === msBeforeSnapshot, 'applyMsFilters does not mutate its input array');

// --- msFilterCount: active dimensions, not active values ---
ok(msFilterCount(MS_DEFAULT_FILTERS) === 0, 'msFilterCount: defaults = 0');
ok(msFilterCount({ hideCompleted: true }) === 1, 'msFilterCount: hideCompleted alone = 1');
ok(msFilterCount({ goals: ['G1', 'G2', 'G3'] }) === 1, 'msFilterCount: multi-value single dimension still counts as 1');
ok(msFilterCount({ hideCompleted: true, goals: ['G1'] }) === 2, 'msFilterCount: both dimensions active = 2');

// ══ 4c. Dashboard visuals: Unbound Time (output model) & daily output ══
const uT = (id, extra = {}) => normalizeTask({ id, name: id, status: 'todo', updatedAt: 1, ...extra });

// today = Theta 27, 2026-08-11 (a Tuesday) -> ISO week W33, Mon 08-10..Sun 08-16.
ok(isoWeekTag('2026-08-11') === 'W33', `sanity: W tag for 2026-08-11: ${isoWeekTag('2026-08-11')}`);

// --- isoWeekRange ---
{
  const r = isoWeekRange('2026-08-11');
  ok(r.start === '2026-08-10' && r.end === '2026-08-16',
    `isoWeekRange: Tue -> Mon..Sun, got ${r.start}..${r.end}`);
}
{
  const r = isoWeekRange('2026-08-10');
  ok(r.start === '2026-08-10' && r.end === '2026-08-16', 'isoWeekRange: Monday is its own week start');
}
{
  const r = isoWeekRange('2026-08-16');
  ok(r.start === '2026-08-10' && r.end === '2026-08-16', 'isoWeekRange: Sunday closes the same week');
}
{
  // Range must span a month boundary cleanly.
  const r = isoWeekRange('2026-09-02');
  ok(r.start === '2026-08-31' && r.end === '2026-09-06',
    `isoWeekRange: spans month boundary, got ${r.start}..${r.end}`);
}

// --- unboundTimeWeek: OUTPUT model (counts completedAt, ignores dueDate) ---
ok(UNBOUND_WEEKLY_TARGET === 5, `UNBOUND_WEEKLY_TARGET is the hand-set dial: ${UNBOUND_WEEKLY_TARGET}`);

{
  const r = unboundTimeWeek([], '2026-08-11');
  ok(r.done === 0 && r.pct === 0 && r.atThreshold === false && r.target === 5,
    `unboundTimeWeek: empty list, got ${JSON.stringify(r)}`);
}

{
  // 5 High+Mid completed this week -> target met.
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push(uT(`d${i}`, { priority: 'High', status: 'done', completedAt: '2026-08-11' }));
  }
  const r = unboundTimeWeek(rows, '2026-08-11');
  ok(r.done === 5 && r.pct === 100 && r.atThreshold === true,
    `unboundTimeWeek: 5/5 target met, got ${JSON.stringify(r)}`);
}

{
  const rows = [
    uT('a', { priority: 'High', status: 'done', completedAt: '2026-08-10' }),
    uT('b', { priority: 'Mid', status: 'done', completedAt: '2026-08-12' }),
  ];
  const r = unboundTimeWeek(rows, '2026-08-11');
  ok(r.done === 2 && r.pct === 40 && r.atThreshold === false,
    `unboundTimeWeek: 2/5 -> 40%, got ${JSON.stringify(r)}`);
}

{
  // THE POINT OF THE MODEL SWAP: a task due months ago but completed this
  // week counts in full. Under the old due-week model this scored zero.
  const rows = [uT('late', { priority: 'High', dueDate: '2026-04-01', status: 'done', completedAt: '2026-08-11' })];
  const r = unboundTimeWeek(rows, '2026-08-11');
  ok(r.done === 1, 'unboundTimeWeek: overdue task completed this week still counts');
}

{
  // Converse: due this week but NOT completed contributes nothing.
  const rows = [uT('open', { priority: 'High', dueDate: '2026-08-12', status: 'todo' })];
  const r = unboundTimeWeek(rows, '2026-08-11');
  ok(r.done === 0, 'unboundTimeWeek: due this week but open contributes nothing');
}

{
  // A task with NO due date at all still counts when completed this week.
  const rows = [uT('nodue', { priority: 'Mid', status: 'done', completedAt: '2026-08-11' })];
  ok(unboundTimeWeek(rows, '2026-08-11').done === 1, 'unboundTimeWeek: dateless task counts on completion');
}

{
  const rows = [
    uT('h', { priority: 'High', status: 'done', completedAt: '2026-08-11' }),
    uT('l', { priority: 'Low', status: 'done', completedAt: '2026-08-11' }),
  ];
  ok(unboundTimeWeek(rows, '2026-08-11').done === 1, 'unboundTimeWeek: Low priority excluded');
}

{
  // Week boundaries are exact on both ends.
  const before = [uT('x', { priority: 'High', status: 'done', completedAt: '2026-08-09' })];
  const after = [uT('y', { priority: 'High', status: 'done', completedAt: '2026-08-17' })];
  ok(unboundTimeWeek(before, '2026-08-11').done === 0, 'unboundTimeWeek: Sunday before window excluded');
  ok(unboundTimeWeek(after, '2026-08-11').done === 0, 'unboundTimeWeek: Monday after window excluded');
}

{
  const rows = [uT('x', { priority: 'High', status: 'done', completedAt: '2026-08-11', deleted: true })];
  ok(unboundTimeWeek(rows, '2026-08-11').done === 0, 'unboundTimeWeek: deleted excluded');
}

{
  const rows = [uT('x', { priority: 'High', status: 'done', completedAt: '' })];
  ok(unboundTimeWeek(rows, '2026-08-11').done === 0, 'unboundTimeWeek: blank completedAt excluded');
}

{
  // Overachievement fills the ring but never overflows it; `done` keeps truth.
  const rows = [];
  for (let i = 0; i < 12; i++) {
    rows.push(uT(`o${i}`, { priority: 'High', status: 'done', completedAt: '2026-08-11' }));
  }
  const r = unboundTimeWeek(rows, '2026-08-11');
  ok(r.done === 12 && r.pct === 100 && r.atThreshold === true,
    `unboundTimeWeek: pct caps at 100 while done stays uncapped, got ${JSON.stringify(r)}`);
}

{
  // Target is injectable so the dial can be raised deliberately.
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push(uT(`t${i}`, { priority: 'High', status: 'done', completedAt: '2026-08-11' }));
  }
  const r = unboundTimeWeek(rows, '2026-08-11', 10);
  ok(r.target === 10 && r.done === 5 && r.pct === 50 && r.atThreshold === false,
    `unboundTimeWeek: custom target honoured, got ${JSON.stringify(r)}`);
}

// --- recentWeeksUnbound ---
{
  const weeks = recentWeeksUnbound([], '2026-08-11', 4);
  ok(weeks.length === 4, `recentWeeksUnbound: n entries, got ${weeks.length}`);
  ok(weeks[3].weekTag === 'W33' && weeks[0].weekTag === 'W30',
    `recentWeeksUnbound: oldest..newest W30..W33, got ${weeks.map(w => w.weekTag).join(',')}`);
}
{
  // Completions land in the correct historical bucket, not all in the last.
  const rows = [
    uT('a', { priority: 'High', status: 'done', completedAt: '2026-07-22' }), // W30
    uT('b', { priority: 'High', status: 'done', completedAt: '2026-08-11' }), // W33
  ];
  const weeks = recentWeeksUnbound(rows, '2026-08-11', 4);
  ok(weeks[0].done === 1 && weeks[1].done === 0 && weeks[2].done === 0 && weeks[3].done === 1,
    `recentWeeksUnbound: buckets by completion week, got ${weeks.map(w => w.done).join(',')}`);
}
{
  const weeks = recentWeeksUnbound([], '2027-01-04', 4);
  ok(weeks.every(w => /^W\d{2}$/.test(w.weekTag) && w.weekTag !== 'W00'),
    `recentWeeksUnbound: no malformed tags across year boundary, got ${weeks.map(w => w.weekTag).join(',')}`);
}
{
  // Year-boundary pooling guard: 2026-W01 and 2027-W01 share a TAG but must
  // not share a bucket. A completion in Jan 2026 must not appear in a Jan
  // 2027 week — this is exactly why the selector ranges on dates, not tags.
  const rows = [uT('old', { priority: 'High', status: 'done', completedAt: '2026-01-02' })];
  const r = unboundTimeWeek(rows, '2027-01-06');
  ok(r.done === 0, 'unboundTimeWeek: same week tag in a different year does not pool');
}

// --- dailyCompletions (unchanged by the model swap) ---
{
  const series = dailyCompletions([], '2026-08-11', 28);
  ok(series.length === 28, `dailyCompletions: window length, got ${series.length}`);
  ok(series[0].iso === '2026-07-15' && series[27].iso === '2026-08-11',
    `dailyCompletions: zero-filled, oldest first, got ${series[0].iso}..${series[27].iso}`);
  ok(series.every(r => r.count === 0), 'dailyCompletions: empty input is all zeros');
}
{
  const rows = [uT('a', { status: 'done', completedAt: '2026-08-11' })];
  ok(dailyCompletions(rows, '2026-08-11', 28)[27].count === 1,
    'dailyCompletions: completion on endISO lands in final bucket');
}
{
  const rows = [uT('a', { status: 'done', completedAt: '2026-07-14' })];
  ok(dailyCompletions(rows, '2026-08-11', 28).reduce((s, r) => s + r.count, 0) === 0,
    'dailyCompletions: day before window start excluded');
}
{
  const rows = [uT('a', { status: 'done', completedAt: '2026-08-12' })];
  ok(dailyCompletions(rows, '2026-08-11', 28).reduce((s, r) => s + r.count, 0) === 0,
    'dailyCompletions: day after endISO excluded');
}
{
  const rows = [
    uT('a', { status: 'done', completedAt: '2026-08-01' }),
    uT('b', { status: 'done', completedAt: '2026-08-01' }),
  ];
  const day = dailyCompletions(rows, '2026-08-11', 28).find(r => r.iso === '2026-08-01');
  ok(day.count === 2, `dailyCompletions: same-date completions sum, got ${day.count}`);
}
{
  const rows = [uT('a', { status: 'done', completedAt: '' })];
  ok(dailyCompletions(rows, '2026-08-11', 28).reduce((s, r) => s + r.count, 0) === 0,
    'dailyCompletions: done with blank completedAt contributes nothing');
}
{
  const rows = [uT('a', { status: 'done', completedAt: '2026-08-01', deleted: true })];
  ok(dailyCompletions(rows, '2026-08-11', 28).reduce((s, r) => s + r.count, 0) === 0,
    'dailyCompletions: deleted done tasks excluded');
}
{
  // dailyCompletions counts ALL priorities — it is an output chart, not the
  // Unbound Time cohort. Guards against someone "helpfully" aligning them.
  const rows = [uT('low', { priority: 'Low', status: 'done', completedAt: '2026-08-11' })];
  ok(dailyCompletions(rows, '2026-08-11', 28)[27].count === 1,
    'dailyCompletions: Low priority still counts (chart is all output)');
}

// ══ 5. Milestones: model + merge + progress ══
const wm = fromWebMilestone({ id: 'ms4_04', name: 'Habit tracker configured', goal: 'G1',
  month: 'M04', due: '2026-04-05', msTag: 'MS4', msWeek: 'MSW14',
  taskIds: ['a05','a06'], completed: true, completedDate: '2026-05-30' });
ok(wm.dueDate === '2026-04-05' && wm.completedAt === '2026-05-30', 'web milestone date mapping');
ok(wm.msTag === 'MS4' && wm.msWeek === 'MSW14' && wm.taskIds.length === 2, 'web milestone tags + links');
ok(normalizeMilestone({ id: 'm1', name: 'X', completed: false, completedAt: '2026-01-01' }).completedAt === '',
   'milestone completedAt cleared when not completed');
ok(normalizeMilestone({}) === null, 'milestone requires id');

// milestone merge rides the same engine
let mres = mergeSyncFile([], { tasks: [], milestones: [{ id: 'm1', name: 'M', updatedAt: 100 }] }, []);
ok(mres.milestones.merged.length === 1 && mres.report.milestones.inserted === 1, 'ms merge insert');
mres = mergeSyncFile([], { tasks: [], milestones: [{ id: 'm1', updatedAt: 200, deleted: true }] },
  [normalizeMilestone({ id: 'm1', name: 'M', updatedAt: 100 })]);
ok(mres.milestones.merged[0].deleted === true && mres.report.milestones.deletedApplied === 1, 'ms tombstone kills live');
mres = mergeSyncFile([], { tasks: [], milestones: [{ id: 'm1', name: 'Stale', updatedAt: 50 }] },
  [normalizeMilestone({ id: 'm1', name: 'Fresh', updatedAt: 100 })]);
ok(mres.milestones.merged[0].name === 'Fresh' && mres.report.milestones.localWon === 1, 'ms local newer wins');
ok(mergeSyncFile([mk('a',100)], { tasks: [{ id:'a', name:'N', updatedAt:200 }] }).merged[0].name === 'N',
   'task merge unchanged by milestone extension (default arg)');

const msP = normalizeMilestone({ id: 'mp', name: 'P', taskIds: ['x1','x2','gone'], updatedAt: 1 });
const msById = taskById([st('x1','done'), st('x2','todo')]);
const prog = milestoneProgress(msP, msById);
ok(prog.done === 1 && prog.total === 2, `milestone progress skips missing links: ${JSON.stringify(prog)}`);
const msMap = milestonesByDueDate([normalizeMilestone({ id:'md', name:'D', dueDate:'2026-07-14', updatedAt:1 })],
  ['2026-07-13','2026-07-14']);
ok(msMap['2026-07-14']?.length === 1, 'milestonesByDueDate');

// ══ 6. Dependencies & subtasks ══
const depTasks = [
  st('blocker', 'todo'),
  st('doneBlocker', 'done'),
  normalizeTask({ id: 'b1', name: 'b1', status: 'todo', blockedBy: ['blocker'], updatedAt: 1 }),
  normalizeTask({ id: 'b2', name: 'b2', status: 'todo', blockedBy: ['doneBlocker'], updatedAt: 1 }),
  normalizeTask({ id: 'b3', name: 'b3', status: 'todo', blockedBy: ['ghost'], updatedAt: 1 }),
];
const depById = taskById(depTasks);
ok(isBlocked(depTasks[2], depById) === true,  'blocked by open task');
ok(isBlocked(depTasks[3], depById) === false, 'done blocker does not block');
ok(isBlocked(depTasks[4], depById) === false, 'missing blocker does not block');

const famTasks = [
  st('p1', 'todo'),
  normalizeTask({ id: 'c1', name: 'c1', status: 'done', parentId: 'p1', updatedAt: 1 }),
  normalizeTask({ id: 'c2', name: 'c2', status: 'todo', parentId: 'p1', updatedAt: 1 }),
  normalizeTask({ id: 'orphan', name: 'o', status: 'todo', parentId: 'nope', updatedAt: 1 }),
];
const cmap = childrenOf(famTasks);
ok(cmap.p1.length === 2, 'childrenOf groups');
const sp = subtaskProgress(famTasks[0], cmap);
ok(sp.done === 1 && sp.total === 2, 'subtaskProgress');
const tops = topLevelTasks(famTasks).map(t => t.id).sort().join(',');
ok(tops === 'orphan,p1', `topLevel surfaces orphans: ${tops}`);

// serialize: optional milestones key present only when given
const serM = serializeTasks([mk('a', 100)], 'Forge', [normalizeMilestone({ id: 'm1', name: 'M', updatedAt: 1 })]);
ok(Array.isArray(serM.milestones) && serM.milestones.length === 1, 'serialize includes milestones when given');
ok(!('milestones' in serializeTasks([mk('a', 100)], 'Forge')), 'serialize omits milestones when absent');
// full-loop: a serialized snapshot (tasks + milestones) merges as a no-op
const loopT = [mk('a', 100)], loopM = [normalizeMilestone({ id: 'm1', name: 'M', updatedAt: 100 })];
const loopRes = mergeSyncFile(loopT, serializeTasks(loopT, 'Forge', loopM), loopM);
ok(loopRes.changed.length === 0 && loopRes.milestones.changed.length === 0, 'snapshot roundtrip is a no-op');

// ══ Runes: data integrity ══
ok(NU_2026_RUNE_ASSIGNMENTS.length === 24, `rune count ${NU_2026_RUNE_ASSIGNMENTS.length}`);
ok(NU_2026_RUNE_ASSIGNMENTS.filter(r => r.domain === 'practical').length === 13, 'practical runes = 13');
ok(NU_2026_RUNE_ASSIGNMENTS.filter(r => r.domain === 'spiritual').length === 7, 'spiritual runes = 7');
ok(NU_2026_RUNE_ASSIGNMENTS.filter(r => r.domain === 'skip').length === 4, 'skip runes = 4');
ok(NU_2026_RUNE_ASSIGNMENTS.every(r => RUNE_GLYPHS[r.name]), 'every rune has a glyph');
ok(new Set(NU_2026_RUNE_ASSIGNMENTS.map(r => r.name)).size === 24, 'no duplicate rune names');

// ══ Rune model ══
const rn = newRune({ name: 'Fehu', glyph: 'ᚠ' });
ok(rn.id === 'rune_Fehu' && rn.earned === false && rn.taskId === '', 'newRune defaults, unlinked/unearned');
ok(normalizeRune({}) === null, 'normalizeRune requires id');
const re1 = normalizeRune({ id: 'rune_X', name: 'X', earned: false, earnedAt: '2026-01-01' });
ok(re1.earnedAt === '', 'rune earnedAt cleared when not earned');
const re2 = normalizeRune({ id: 'rune_Y', name: 'Y', earned: true, earnedAt: '2026-11-01', taskId: 't_1' });
ok(re2.earned === true && re2.earnedAt === '2026-11-01' && re2.taskId === 't_1', 'earned rune keeps earnedAt + taskId link');

// ══ Rune sync: third collection, same LWW/tombstone engine ══
const rune = (id, ua, extra = {}) => normalizeRune({ id, name: id, updatedAt: ua, ...extra });
let rr = mergeSyncFile([], { tasks: [], milestones: [], runes: [{ id: 'rune_Fehu', name: 'Fehu', updatedAt: 100 }] }, [], []);
ok(rr.runes.merged.length === 1 && rr.report.runes.inserted === 1, 'rune merge insert');
rr = mergeSyncFile([], { tasks: [], runes: [{ id: 'rune_Fehu', name: 'Fehu', earned: true, updatedAt: 200 }] },
  [], [rune('rune_Fehu', 100)]);
ok(rr.runes.merged[0].earned === true && rr.report.runes.updated === 1, 'rune earned via newer sync wins');
rr = mergeSyncFile([], { tasks: [], runes: [{ id: 'rune_Fehu', updatedAt: 50, deleted: true }] },
  [], [rune('rune_Fehu', 100)]);
ok(rr.runes.merged[0].deleted === false && rr.report.runes.localWon === 1, 'stale rune tombstone cannot kill newer local');
// seed timestamp is below any plausible real edit → real edits always win
ok(1000000000000 < Date.now(), 'seed timestamp is in the past');
// task/milestone shape unchanged by the runes extension (defaults)
ok(mergeSyncFile([mk('a', 100)], { tasks: [{ id: 'a', name: 'N', updatedAt: 200 }] }).merged[0].name === 'N',
   'task merge unaffected by runes arg default');

// serialize carries runes only when given
const serR = serializeTasks([mk('a', 100)], 'Forge', [], [rune('rune_Fehu', 1)]);
ok(Array.isArray(serR.runes) && serR.runes.length === 1, 'serialize includes runes when given');
ok(!('runes' in serializeTasks([mk('a', 100)], 'Forge')), 'serialize omits runes when absent');

// ══ Notifications: pure trigger construction ══
const NOW = new Date(2026, 6, 18, 8, 0, 0);          // Sat Jul 18 2026, 08:00 local
const tk = (id, due, extra = {}) => ({
  id, name: id, dueDate: due, status: 'todo', completed: false,
  deleted: false, goal: 'G1', priority: 'Mid', blockedBy: [], ...extra,
});
const mk_ms = (id, due, extra = {}) => ({
  id, name: id, dueDate: due, completed: false, deleted: false,
  goal: 'G3', msTag: 'MS8', ...extra,
});
const B = (o) => buildTriggers({ now: NOW, ...o });

// parseTime
ok(parseTime('09:00').h === 9 && parseTime('09:00').min === 0, 'parseTime basic');
ok(parseTime('7:30').h === 7 && parseTime('7:30').min === 30, 'parseTime single-digit hour');
ok(parseTime('bogus').h === 9, 'parseTime falls back to 09:00');
ok(parseTime('99:99').h === 23 && parseTime('99:99').min === 59, 'parseTime clamps');

// parseLead
ok(parseLead('0,1').join(',') === '0,1', 'parseLead basic');
ok(parseLead('3,1,1,0').join(',') === '0,1,3', 'parseLead dedupes + sorts');
ok(parseLead('').join(',') === '0,1', 'parseLead empty -> default');
ok(parseLead('abc').join(',') === '0,1', 'parseLead garbage -> default');
ok(parseLead('99,-5,2').join(',') === '2', 'parseLead drops out-of-range');

// lead offsets produce one trigger each
let tr = B({ tasks: [tk('a', '2026-07-25')], lead: [0, 1, 3] });
ok(tr.length === 3, `three leads -> three triggers, got ${tr.length}`);
ok(tr[0].fireAt < tr[1].fireAt, 'sorted nearest-first');
ok(tr[0].data.lead === 3, 'earliest trigger is the largest lead');

// day wording
tr = B({ tasks: [tk('a', '2026-07-25')], lead: [0, 1, 5] });
ok(tr.find(x => x.data.lead === 0).body.startsWith('Due today'), 'lead 0 -> Due today');
ok(tr.find(x => x.data.lead === 1).body.startsWith('Due tomorrow'), 'lead 1 -> Due tomorrow');
ok(tr.find(x => x.data.lead === 5).body.startsWith('Due in 5 days'), 'lead 5 -> Due in 5 days');

// past triggers dropped; today-at-09:00 still ahead of 08:00 now
tr = B({ tasks: [tk('a', '2026-07-18')], lead: [0, 1], time: '09:00' });
ok(tr.length === 1 && tr[0].data.lead === 0, 'yesterday-lead dropped, today 09:00 kept');
tr = B({ tasks: [tk('a', '2026-07-18')], lead: [0], time: '07:00' });
ok(tr.length === 0, 'today but time already passed -> dropped');

// overdue tasks never schedule
ok(B({ tasks: [tk('a', '2026-07-01')], lead: [0, 1] }).length === 0, 'overdue -> no triggers');

// completed / deleted / undated excluded
ok(B({ tasks: [tk('a', '2026-07-25', { status: 'done' })] }).length === 0, 'done excluded');
ok(B({ tasks: [tk('a', '2026-07-25', { completed: true })] }).length === 0, 'completed flag excluded');
ok(B({ tasks: [tk('a', '2026-07-25', { deleted: true })] }).length === 0, 'deleted excluded');
ok(B({ tasks: [tk('a', '')] }).length === 0, 'no due date -> no trigger');

// horizon
ok(B({ tasks: [tk('a', '2027-01-01')], lead: [0] }).length === 0, 'beyond 90-day horizon dropped');

// blocked marker
const blockedSet = [tk('a', '2026-07-25', { blockedBy: ['b'] }), tk('b', '2026-08-01')];
ok(B({ tasks: blockedSet, lead: [0] }).find(x => x.data.taskId === 'a').body.includes('blocked'),
   'blocked task marked');
const unblockedSet = [tk('a', '2026-07-25', { blockedBy: ['b'] }), tk('b', '2026-08-01', { status: 'done' })];
ok(!B({ tasks: unblockedSet, lead: [0] }).find(x => x.data.taskId === 'a').body.includes('blocked'),
   'dependency done -> not blocked');
const ghostSet = [tk('a', '2026-07-25', { blockedBy: ['nonexistent'] })];
ok(!B({ tasks: ghostSet, lead: [0] })[0].body.includes('blocked'), 'stale blockedBy id ignored');

// milestones use their own channel and prefix
tr = B({ milestones: [mk_ms('m1', '2026-07-25')], lead: [0] });
ok(tr[0].channelId === CHANNELS.milestones, 'milestone channel');
ok(tr[0].title.startsWith('Milestone: '), 'milestone title prefixed');
ok(tr[0].body.includes('MS8'), 'milestone body carries msTag');

// tasks and milestones interleave by time
tr = B({ tasks: [tk('t1', '2026-07-30')], milestones: [mk_ms('m1', '2026-07-20')], lead: [0] });
ok(tr[0].data.kind === 'milestone', 'earlier milestone sorts before later task');

// cap
const many = Array.from({ length: 60 }, (_, i) =>
  tk('t' + i, `2026-08-${String((i % 28) + 1).padStart(2, '0')}`));
ok(B({ tasks: many, lead: [0, 1] }).length === MAX_SCHEDULED, `capped at ${MAX_SCHEDULED}`);

// deterministic
const once = B({ tasks: many, lead: [0, 1] }).map(x => x.id).join('|');
const twice = B({ tasks: many, lead: [0, 1] }).map(x => x.id).join('|');
ok(once === twice, 'buildTriggers is deterministic');

// ids unique
const idset = new Set(B({ tasks: many, lead: [0, 1] }).map(x => x.id));
ok(idset.size === MAX_SCHEDULED, 'trigger ids unique');

// configured time respected
tr = B({ tasks: [tk('a', '2026-07-25')], lead: [0], time: '18:45' });
ok(tr[0].fireAt.getHours() === 18 && tr[0].fireAt.getMinutes() === 45, 'custom time honoured');

// summarize
const s = summarize(B({ tasks: [tk('t1', '2026-07-25')], milestones: [mk_ms('m1', '2026-07-22')], lead: [0] }));
ok(s.total === 2 && s.tasks === 1 && s.milestones === 1, 'summarize counts');
ok(s.nextTitle.startsWith('Milestone: '), 'summarize next is soonest');
ok(summarize([]).total === 0 && summarize([]).nextAt === null, 'summarize empty');

// ══ 7. Viability flag + retired status ══
// A flagged task is OPEN but never "behind"; a retired task is closed history
// that is neither done nor missed. Both must stay out of every denominator
// and every nag (overdue, notifications, calendar), and a retired blocker
// must release its dependents.
const vt = (id, extra = {}) =>
  normalizeTask({ id, name: id, status: 'todo', updatedAt: 1, ...extra });

// vocabulary
ok(STATUSES.includes('retired') && STATUSES.length === 5, 'retired is a status');
ok(BOARD_STATUSES.length === 4 && !BOARD_STATUSES.includes('retired'), 'board never gets a retired lane');
ok(BOARD_STATUSES.every(x => STATUSES.includes(x)), 'board statuses are a subset of statuses');
ok(STATUS_LABELS.retired === 'Retired', 'retired has a label');
ok(FLAGS.length === 5 && FLAGS.every(f => !!FLAG_LABELS[f]), 'every flag reason has a label');

// model
const vnt = newTask({ name: 'x' });
ok(vnt.flag === '' && vnt.flagDate === '', 'newTask starts unflagged');
const vnf = normalizeTask({ id: 'f1', name: 'f', flag: 'obsolete', flagDate: '2026-10-19' });
ok(vnf.flag === 'obsolete' && vnf.flagDate === '2026-10-19', 'flag fields carried');
ok(normalizeTask({ id: 'f2', name: 'f', flag: 'banana' }).flag === '', 'invalid flag clamped to unflagged');
const vleg = normalizeTask({ id: 'f3', name: 'f' });
ok(vleg.flag === '' && vleg.flagDate === '', 'legacy task without flag fields -> unflagged');
const vret = normalizeTask({
  id: 'r1', name: 'r', status: 'retired', completed: true, completedAt: '2026-10-01',
  flag: 'wrong-scope', flagDate: '2026-10-19',
});
ok(vret.status === 'retired' && vret.completed === false && vret.completedAt === '', 'retired is not completed');
ok(vret.flag === 'wrong-scope' && vret.flagDate === '2026-10-19', 'retired keeps its reason and date');

// sync: retired + flag survive the protocol's normalize step
const vsync = mergeSyncFile([], { version: 1, tasks: [
  { id: 's1', name: 's', status: 'retired', flag: 'plan-changed', flagDate: '2026-10-19', updatedAt: 5 },
] });
ok(vsync.changed.length === 1 && vsync.changed[0].status === 'retired'
  && vsync.changed[0].flag === 'plan-changed', 'retired + flag survive sync merge');

// helpers
ok(isFlagged(vt('a', { flag: 'flagged' })) === true, 'isFlagged: flagged open task');
ok(isFlagged(vt('a')) === false, 'isFlagged: unflagged task');
ok(isFlagged(vt('a', { flag: 'obsolete', status: 'done' })) === false, 'isFlagged: done is resolved');
ok(isFlagged(vt('a', { flag: 'obsolete', status: 'retired' })) === false, 'isFlagged: retired is resolved');
ok(isRetired(vt('a', { status: 'retired' })) === true && isRetired(vt('a')) === false, 'isRetired');
ok(flagAgeDays(vt('a', { flag: 'flagged', flagDate: '2026-10-12' }), '2026-10-19') === 7, 'flagAgeDays counts days');
ok(flagAgeDays(vt('a', { flag: 'flagged' }), '2026-10-19') === null, 'flagAgeDays: no date -> null');
ok(flagAgeDays(vt('a', { flagDate: '2026-10-25' }), '2026-10-19') === 0, 'flagAgeDays clamps future date to 0');

// overdue
ok(isOverdue(vt('o', { dueDate: '2026-10-01' }), '2026-10-19') === true, 'unflagged past-due is overdue');
ok(isOverdue(vt('o', { dueDate: '2026-10-01', flag: 'obsolete' }), '2026-10-19') === false, 'flagged is never overdue');
ok(isOverdue(vt('o', { dueDate: '2026-10-01', status: 'retired' }), '2026-10-19') === false, 'retired is never overdue');

// calendar mapping
const vdm = tasksByDueDate([
  vt('a', { dueDate: '2026-10-19' }),
  vt('b', { dueDate: '2026-10-19', status: 'retired' }),
  vt('c', { dueDate: '2026-10-19', flag: 'flagged' }),
], ['2026-10-19']);
ok(vdm['2026-10-19'].map(t => t.id).join(',') === 'a,c', 'retired off the calendar; flagged stays');

// dashboard stats
const VTODAY = '2026-10-19';
const vg = gregToGreek(VTODAY);
const vr = greekMonthRange(vg.monthId, vg.year);
const vstats = dashboardStats([
  vt('open1', { goal: 'G1', dueDate: '2026-10-01' }),
  vt('flag1', { goal: 'G1', dueDate: '2026-10-02', flag: 'obsolete', flagDate: '2026-10-10' }),
  vt('flag2', { goal: 'G2', flag: 'flagged', flagDate: '2026-10-15' }),
  vt('flag3', { goal: 'G2', flag: 'flagged' }),
  vt('soon1', { goal: 'G3', dueDate: '2026-10-21' }),
  vt('soonFlag', { goal: 'G3', dueDate: '2026-10-21', flag: 'plan-changed', flagDate: '2026-10-18' }),
  vt('ret1', { goal: 'G1', status: 'retired', flag: 'obsolete', flagDate: vr.start }),
  vt('ret2', { goal: 'G2', status: 'retired', flag: 'wrong-scope', flagDate: '2026-01-05' }),
  vt('done1', { goal: 'G1', status: 'done', completedAt: vr.start }),
], VTODAY);
ok(vstats.open === 6, `retired excluded from open; flagged still open (${vstats.open})`);
ok(vstats.overdue.map(t => t.id).join(',') === 'open1', 'flagged excluded from overdue');
ok(vstats.dueSoon.map(t => t.id).join(',') === 'soon1', 'flagged excluded from due-soon');
ok(vstats.flagged.map(t => t.id).join(',') === 'flag1,flag2,soonFlag,flag3',
  `flagged worklist: oldest first, undated last (${vstats.flagged.map(t => t.id)})`);
ok(vstats.retiredThisMonth === 1, `retiredThisMonth counts by flagDate in the Greek month (${vstats.retiredThisMonth})`);
ok(vstats.doneThisMonth === 1, 'doneThisMonth unaffected by retirements');
ok(vstats.byGoal.G1.open === 2 && vstats.byGoal.G1.flagged === 1
  && vstats.byGoal.G1.retiredThisMonth === 1 && vstats.byGoal.G1.doneThisMonth === 1, 'byGoal G1 counts');
ok(vstats.byGoal.G2.open === 2 && vstats.byGoal.G2.flagged === 2
  && vstats.byGoal.G2.retiredThisMonth === 0, 'byGoal G2 counts (out-of-month retirement excluded)');
ok(vstats.byGoal.G3.open === 2 && vstats.byGoal.G3.flagged === 1, 'byGoal G3 counts');

// sections
const vsec = [
  vt('s1', { goal: 'G1', section: 'S', status: 'done' }),
  vt('s2', { goal: 'G1', section: 'S' }),
  vt('s3', { goal: 'G1', section: 'S', status: 'retired' }),
  vt('s4', { goal: 'G1', section: 'S', flag: 'obsolete', dueDate: '2026-10-01' }),
];
const vnode = buildGoalSections(vsec, [], VTODAY)[0].sections.find(x => x.section === 'S');
ok(vnode.total === 3 && vnode.done === 1 && vnode.open === 2 && vnode.retired === 1,
  'section: retired counted apart from total/open/done');
ok(vnode.flagged === 1 && vnode.overdue === 0, 'section: flagged task not overdue');
ok(Math.abs(vnode.progress - 1 / 3) < 1e-9, 'section: retired excluded from progress denominator');

// dependencies / subtasks / milestones
const vdep = [vt('blk', { status: 'retired' }), vt('dep', { blockedBy: ['blk'] }),
  vt('blk2'), vt('dep2', { blockedBy: ['blk2'] })];
const vdepById = taskById(vdep);
ok(isBlocked(vdep[1], vdepById) === false, 'retired blocker unblocks its dependents');
ok(isBlocked(vdep[3], vdepById) === true, 'live blocker still blocks');

const vkids = [vt('par'), vt('k1', { parentId: 'par', status: 'done' }),
  vt('k2', { parentId: 'par' }), vt('k3', { parentId: 'par', status: 'retired' })];
const vkp = subtaskProgress(vkids[0], childrenOf(vkids));
ok(vkp.done === 1 && vkp.total === 2, 'retired subtasks leave n/m');
const vmp = milestoneProgress(
  normalizeMilestone({ id: 'mx', name: 'M', taskIds: ['k1', 'k2', 'k3'], updatedAt: 1 }),
  taskById(vkids));
ok(vmp.done === 1 && vmp.total === 2, 'retired tasks leave milestone n/m');

const vrp = [vt('rpar', { status: 'retired' }), vt('rkid', { parentId: 'rpar' })];
ok(topLevelTasks(vrp).map(t => t.id).sort().join(',') === 'rkid,rpar',
  'child of a retired parent surfaces at top level (never silently vanishes)');

// filters + sorting
const vaf = [vt('live1'), vt('ret', { status: 'retired' }), vt('dn', { status: 'done' })];
ok(applyFilters(vaf, DEFAULT_FILTERS).map(t => t.id).join(',') === 'live1,dn', 'retired hidden by default');
ok(applyFilters(vaf, { statuses: ['retired'] }).map(t => t.id).join(',') === 'ret', 'status filter reveals retired');
ok(applyFilters(vaf, { statuses: ['todo', 'retired'] }).length === 2, 'retired composes with other statuses');
ok(sanitizeFilters({ statuses: ['retired'] }).statuses[0] === 'retired', 'retired is valid filter vocab');
ok(filterCount({ statuses: ['retired'] }) === 1, 'retired status filter counts as one dimension');
ok(sortTasksForList([vt('r', { status: 'retired' }), vt('t'), vt('dn', { status: 'done' })], 'status')
  .map(t => t.id).join(',') === 't,dn,r', 'status sort puts retired last');
ok(groupByStatus(vaf).retired.length === 1, 'groupByStatus carries a retired bucket');

// notifications
ok(B({ tasks: [tk('a', '2026-07-25', { flag: 'flagged' })] }).length === 0, 'flagged tasks never notify');
ok(B({ tasks: [tk('a', '2026-07-25', { status: 'retired' })] }).length === 0, 'retired tasks never notify');
const vnb = [tk('a', '2026-07-25', { blockedBy: ['b'] }), tk('b', '2026-08-01', { status: 'retired' })];
ok(!B({ tasks: vnb, lead: [0] }).find(x => x.data.taskId === 'a').body.includes('blocked'),
  'retired blocker not marked blocked in notifications');

// hideFlagged filter (v0.10.3)
ok(DEFAULT_FILTERS.hideFlagged === false, 'hideFlagged defaults off — flagged tasks visible out of the box');
ok(sanitizeFilters({ hideCompleted: true, goals: ['G1'] }).hideFlagged === false,
  'pre-feature saved filters (no hideFlagged key) load as unflagged-visible');
ok(sanitizeFilters({ hideFlagged: 1 }).hideFlagged === true, 'sanitizeFilters coerces truthy hideFlagged');
ok(filterCount({ hideFlagged: true }) === 1, 'filterCount: hideFlagged alone = 1');
const vhf = [vt('plain'), vt('fl', { flag: 'flagged' }), vt('fr', { flag: 'obsolete' }),
  vt('fdone', { flag: 'obsolete', status: 'done' }), vt('fret', { flag: 'obsolete', status: 'retired' })];
ok(applyFilters(vhf, DEFAULT_FILTERS).map(t => t.id).join(',') === 'plain,fl,fr,fdone',
  'flagged visible by default (retired still hidden)');
ok(applyFilters(vhf, { hideFlagged: true }).map(t => t.id).join(',') === 'plain,fdone',
  'hideFlagged drops open flagged tasks only; a done task keeping its reason stays');
ok(applyFilters(vhf, { hideFlagged: true, statuses: ['retired'] }).map(t => t.id).join(',') === 'fret',
  'hideFlagged does not hide a retired task (resolved flags are not "flagged")');
ok(applyFilters(vhf, { hideFlagged: true, hideCompleted: true }).map(t => t.id).join(',') === 'plain',
  'hideFlagged + hideCompleted compose (strict AND)');

// storage: schema/SQL consistency (expo-sqlite can't load under node, so this
// is a static guard against the classic column/placeholder mismatch)
const storageSrc = readFileSync(join(root, 'lib', 'storage.js'), 'utf8');
const vins = /INSERT INTO tasks \(([^)]*)\)\s*VALUES \(([^)]*)\)/.exec(storageSrc);
const vinsCols = vins[1].split(',').map(x => x.trim()).filter(Boolean);
const vinsQs = vins[2].split(',').map(x => x.trim());
ok(vinsCols.length === vinsQs.length && vinsQs.every(x => x === '?'),
  `task upsert: ${vinsCols.length} columns match ${vinsQs.length} placeholders`);
ok(vinsCols.includes('flag') && vinsCols.includes('flag_date'), 'task upsert writes flag columns');
const vupBlock = /const UPSERT_SQL = `([\s\S]*?)`;/.exec(storageSrc)[1];
for (const c of vinsCols.filter(c => c !== 'id' && c !== 'created_at')) {
  ok(vupBlock.includes(`${c} = excluded.${c}`), `task upsert updates ${c} on conflict`);
}
const vcreate = /CREATE TABLE IF NOT EXISTS tasks \(([\s\S]*?)\);/.exec(storageSrc)[1];
ok(vcreate.includes('flag TEXT') && vcreate.includes('flag_date TEXT'), 'fresh-install CREATE carries flag columns');
ok(/SCHEMA_VERSION = 5/.test(storageSrc), 'schema version is 5');
ok(/\n\s*5: async \(db\)/.test(storageSrc) && storageSrc.includes("PRAGMA table_info(tasks)"),
  'migration 5 exists and is guarded by PRAGMA table_info');

// sync transport: signed-in reads, anonymous fallback only when no token exists
{
  const realFetch = globalThis.fetch;
  let calls = [];
  const stub = (status, body = { version: SYNC_FILE_VERSION, tasks: [] }) => {
    calls = [];
    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url, opts });
      return { status, ok: status >= 200 && status < 300, json: async () => body, text: async () => '' };
    };
  };
  const threw = async (fn) => { try { await fn(); return false; } catch (e) { return e.message; } };

  stub(200);
  await fetchSyncFile();
  ok(calls[0].url.startsWith(`${DEFAULT_SYNC_URL}?t=`), 'no token reads the raw URL');
  ok(!calls[0].opts.headers.Authorization, 'no token sends no Authorization header');

  stub(200);
  await fetchSyncFile({ token: '   ' });
  ok(calls[0].url.startsWith(DEFAULT_SYNC_URL), 'blank token counts as no token');

  stub(200);
  const got = await fetchSyncFile({ token: ' abc ' });
  ok(got.version === SYNC_FILE_VERSION, 'signed-in read returns the file');
  ok(calls[0].url.startsWith('https://api.github.com/repos/Lightbearer77/Forge/contents/forge-sync.json?t='),
    'token reads the Contents API');
  ok(calls[0].opts.headers.Authorization === 'token abc', 'token is trimmed into the header');
  ok(calls[0].opts.headers.Accept === 'application/vnd.github.raw+json', 'raw media type requested');

  for (const status of [401, 403, 404, 500]) {
    stub(status);
    ok(await threw(() => fetchSyncFile({ token: 'abc' })), `signed-in HTTP ${status} is an error`);
    ok(calls.length === 1, `signed-in HTTP ${status} never falls back to the raw URL`);
  }

  stub(404);
  ok((await fetchSyncFile()) === null, 'anonymous 404 returns null');

  stub(200, { version: 99 });
  ok(await threw(() => fetchSyncFile({ token: 'abc' })), 'unknown version is rejected');

  globalThis.fetch = realFetch;
}

// ══ 7b. Push merges first (PUSH must never roll back what Claude published) ══
{
  const realFetch = globalThis.fetch;
  const threw = async (fn) => { try { await fn(); return false; } catch (e) { return e.message; } };
  const T = (id, name, updatedAt, over = {}) => normalizeTask({ id, name, goal: 'G1', updatedAt, createdAt: 1, ...over });
  const TOMB = (id, updatedAt) => ({ id, updatedAt, deleted: true });
  const file = (tasks, extra = {}) => ({ version: SYNC_FILE_VERSION, lastUpdated: 'x', updatedBy: 'Claude:G1', tasks, ...extra });

  // A tiny GitHub: one file with a sha, blobs by sha, PUT guarded by sha.
  const fakeGithub = (initial, { raceOnPut = null, blobStatus = 200 } = {}) => {
    const st = { file: initial, sha: initial ? 'sha1' : null, n: 1, calls: [], puts: 0, raced: 0, blobs: new Map() };
    if (initial) st.blobs.set('sha1', initial);
    const write = (obj) => { st.n++; st.sha = `sha${st.n}`; st.file = obj; st.blobs.set(st.sha, obj); };
    const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => JSON.stringify(body) });
    globalThis.fetch = async (url, opts = {}) => {
      st.calls.push({ url, opts });
      const method = opts.method || 'GET';
      if (url.includes('/git/blobs/')) {
        if (blobStatus !== 200) return res(blobStatus, {});
        const sha = url.split('/git/blobs/')[1].split('?')[0];
        return st.blobs.has(sha) ? res(200, st.blobs.get(sha)) : res(404, {});
      }
      if (method === 'GET') return st.sha ? res(200, { sha: st.sha }) : res(404, {});
      st.puts++;
      if (raceOnPut && st.raced < raceOnPut.times) { st.raced++; write(raceOnPut.make(st)); }
      const body = JSON.parse(opts.body);
      if (st.sha && !body.sha) return res(422, {});
      if ((body.sha ?? null) !== st.sha) return res(409, {});
      st.lastBody = body;
      write(JSON.parse(Buffer.from(body.content, 'base64').toString('utf8')));
      return res(200, {});
    };
    return st;
  };
  const ids = (f) => (f.tasks || []).map(t => t.id).sort().join(',');
  const byId = (f, id) => (f.tasks || []).find(t => t.id === id);

  // protocol: probe, read that blob, PUT with that sha
  let gh = fakeGithub(file([T('a', 'A', 1000)]));
  let out = await pushSyncFile({ token: 'abc', tasks: [T('a', 'A', 1000)], milestones: [] });
  ok(gh.calls[0].opts.headers.Accept === 'application/vnd.github.object+json', 'push probe works past 1 MB');
  ok(gh.calls[1].url.includes('/git/blobs/sha1') && gh.calls[1].opts.headers.Accept === 'application/vnd.github.raw+json', 'push reads the blob at the probed sha');
  ok(JSON.parse(gh.lastBody ? JSON.stringify(gh.lastBody) : '{}').sha === 'sha1', 'push sends the probed sha');
  ok(out.pushed === 1 && out.changed.tasks.length === 0, 'nothing to pull in when local is current');

  // the bug this fixes: Claude published a tombstone, the phone still has the live task
  gh = fakeGithub(file([TOMB('x', 5000), T('keep', 'Keep', 1000)]));
  out = await pushSyncFile({ token: 'abc', tasks: [T('x', 'Live X', 1000), T('keep', 'Keep', 1000)], milestones: [] });
  ok(byId(gh.file, 'x')?.deleted === true, 'a newer remote tombstone survives a push');
  ok(out.changed.tasks.length === 1 && out.changed.tasks[0].id === 'x' && out.changed.tasks[0].deleted, 'the tombstone is handed back to apply locally');

  // newer remote edit and remote-only record are kept, local-only is kept
  gh = fakeGithub(file([T('a', 'A from Claude', 9000), T('r', 'Remote only', 2000)]));
  out = await pushSyncFile({ token: 'abc', tasks: [T('a', 'A old', 1000), T('l', 'Local only', 3000)], milestones: [] });
  ok(byId(gh.file, 'a').name === 'A from Claude', 'a newer remote edit wins');
  ok(ids(gh.file) === 'a,l,r', 'push keeps remote-only and local-only records (union)');
  ok(out.changed.tasks.map(t => t.id).sort().join(',') === 'a,r', 'both remote arrivals are handed back');

  // newer local edit wins and nothing needs pulling
  gh = fakeGithub(file([T('a', 'A old', 1000)]));
  out = await pushSyncFile({ token: 'abc', tasks: [T('a', 'A phone edit', 7000)], milestones: [] });
  ok(byId(gh.file, 'a').name === 'A phone edit' && out.changed.tasks.length === 0, 'a newer local edit wins and is pushed');

  // a newer local edit resurrects an older remote tombstone (symmetric LWW)
  gh = fakeGithub(file([TOMB('z', 1000)]));
  await pushSyncFile({ token: 'abc', tasks: [T('z', 'Z back', 4000)], milestones: [] });
  ok(byId(gh.file, 'z').deleted !== true, 'a newer local edit beats an older tombstone');

  // milestones and runes are merged too
  gh = fakeGithub(file([], {
    milestones: [{ id: 'ms1', name: 'Remote MS', goal: 'G4', updatedAt: 5000, createdAt: 1 }],
    runes: [{ id: 'rune_Remote', name: 'Remote', updatedAt: 5000, createdAt: 1 }],
  }));
  out = await pushSyncFile({ token: 'abc', tasks: [], milestones: [], runes: [] });
  ok((gh.file.milestones || []).some(m => m.id === 'ms1') && (gh.file.runes || []).some(r => r.id === 'rune_Remote'), 'remote milestones and runes are kept');
  ok(out.changed.milestones.length === 1 && out.changed.runes.length === 1, 'they are handed back too');

  // someone publishes between our read and our PUT: retry from the new file, lose nothing
  gh = fakeGithub(file([T('a', 'A', 1000)]), { raceOnPut: { times: 1, make: (st) => file([...st.file.tasks, T('claude_new', 'Published mid-push', 8000)]) } });
  out = await pushSyncFile({ token: 'abc', tasks: [T('a', 'A', 1000), T('l', 'Local', 2000)], milestones: [] });
  ok(gh.puts === 2, 'a collision causes exactly one retry');
  ok(ids(gh.file) === 'a,claude_new,l', 'the record published mid-push is not overwritten');
  ok(out.changed.tasks.some(t => t.id === 'claude_new'), 'and it is handed back to apply locally');

  // it gives up rather than overwrite blindly
  gh = fakeGithub(file([T('a', 'A', 1000)]), { raceOnPut: { times: 99, make: (st) => file(st.file.tasks.concat(T(`c${st.n}`, 'c', 8000))) } });
  const msg = await threw(() => pushSyncFile({ token: 'abc', tasks: [T('a', 'A', 1000)], milestones: [] }));
  ok(msg && /colliding/.test(msg) && gh.puts === 3, 'three collisions in a row is an error after 3 attempts');
  ok(!(gh.file.tasks || []).some(t => t.name === 'A' && t.updatedAt === 1000 && gh.file.updatedBy === 'Forge'), 'the failed push never overwrote the file');

  // first publish: no file yet
  gh = fakeGithub(null);
  out = await pushSyncFile({ token: 'abc', tasks: [T('a', 'A', 1000)], milestones: [] });
  ok(gh.calls.every(c => !c.url.includes('/git/blobs/')) && gh.lastBody.sha === undefined && ids(gh.file) === 'a', 'first publish skips the read and sends no sha');

  // refusals write nothing
  gh = fakeGithub({ version: 99, tasks: [] });
  ok(await threw(() => pushSyncFile({ token: 'abc', tasks: [], milestones: [] })) && gh.puts === 0, 'unknown remote version is refused, nothing written');
  gh = fakeGithub(file([]), { blobStatus: 500 });
  ok(await threw(() => pushSyncFile({ token: 'abc', tasks: [], milestones: [] })) && gh.puts === 0, 'an unreadable remote file is refused, nothing written');
  ok(await threw(() => pushSyncFile({ token: '', tasks: [], milestones: [] })), 'no token is an error');

  globalThis.fetch = realFetch;
}


// ══ 8. Goal-scoped publishing (tools/scope-guard.mjs + claude-publish.mjs) ══
{
  const { checkScope, parseScopeArgs, GOALS: GUARD_GOALS } =
    await import(pathToFileURL(join(root, 'tools', 'scope-guard.mjs')).href);

  ok(JSON.stringify(GUARD_GOALS) === JSON.stringify(GOALS), 'guard goal list matches the model');

  const T = (id, goal, over = {}) => ({ id, name: id, goal, updatedAt: 1000, ...over });
  const M = (id, goal, over = {}) => ({ id, name: id, goal, completed: false, updatedAt: 1000, ...over });
  const current = {
    tasks: [T('t1', 'G1'), T('t4', 'G4'), T('t4b', 'G4'), { id: 'tnogoal', name: 'x', updatedAt: 1000 }],
    milestones: [M('m4', 'G4'), M('m4done', 'G4', { completed: true }), M('m1', 'G1')],
  };
  const run = (changes, goal, admin = false) => checkScope({ changes, current, goal, admin });
  const bad = (r, text) => !r.ok && r.violations.some(v => v.includes(text));

  // own-goal writes pass
  ok(run({ tasks: [T('t4', 'G4', { updatedAt: 2000, name: 'edited' })] }, 'G4').ok, 'own-goal update passes');
  ok(run({ tasks: [T('new1', 'G4', { updatedAt: 2000 })] }, 'G4').ok, 'new own-goal task passes');
  ok(run({ tasks: [{ id: 't4', updatedAt: 2000, deleted: true }] }, 'G4').ok, 'own-goal tombstone passes');
  ok(run({ milestones: [M('m4', 'G4', { updatedAt: 2000, notes: 'n' })] }, 'G4').ok, 'own-goal milestone edit passes');
  ok(run({ tasks: [T('t4', 'G4', { updatedAt: 2000 })], milestones: [M('new_ms', 'G4', { updatedAt: 2000 })] }, 'G4').checked === 2, 'counts what it checked');

  // other goals are refused
  ok(bad(run({ tasks: [T('t1', 'G1', { updatedAt: 2000 })] }, 'G4'), 'belongs to G1'), 'editing another goal\'s task is refused');
  ok(bad(run({ tasks: [T('t4', 'G1', { updatedAt: 2000 })] }, 'G4'), 'sets goal G1'), 'moving own task to another goal is refused');
  ok(bad(run({ tasks: [T('new1', 'G1', { updatedAt: 2000 })] }, 'G4'), 'sets goal G1'), 'creating a task for another goal is refused');
  ok(bad(run({ tasks: [{ id: 't1', updatedAt: 2000, deleted: true }] }, 'G4'), 'belongs to G1'), 'deleting another goal\'s task is refused');
  ok(bad(run({ milestones: [M('m1', 'G1', { updatedAt: 2000 })] }, 'G4'), 'belongs to G1'), 'editing another goal\'s milestone is refused');
  ok(bad(run({ tasks: [{ id: 't4', updatedAt: 2000, deleted: true, goal: 'G1' }] }, 'G4'), 'tombstone names goal'), 'tombstone naming another goal is refused');

  // a goal-less record is treated as G1, exactly as normalizeTask does
  ok(bad(run({ tasks: [T('tnogoal', 'G4', { updatedAt: 2000 })] }, 'G4'), 'belongs to G1'), 'goal-less live record counts as G1');
  ok(run({ tasks: [T('tnogoal', 'G1', { updatedAt: 2000 })] }, 'G1').ok, 'goal-less live record is editable by G1');

  // missing goal would silently become G1
  ok(bad(run({ tasks: [{ id: 't4', name: 'x', updatedAt: 2000 }] }, 'G4'), 'explicit goal'), 'entry without a goal is refused');
  ok(bad(run({ tasks: [T('t4', 'G9', { updatedAt: 2000 })] }, 'G4'), 'explicit goal'), 'entry with an invalid goal is refused');

  // milestone completion is Connor's
  ok(bad(run({ milestones: [M('m4', 'G4', { updatedAt: 2000, completed: true })] }, 'G4'), 'completion is manual'), 'completing a milestone is refused');
  ok(bad(run({ milestones: [M('m4done', 'G4', { updatedAt: 2000, completed: false })] }, 'G4'), 'completion is manual'), 'un-completing a milestone is refused');
  ok(bad(run({ milestones: [M('new_ms', 'G4', { updatedAt: 2000, completed: true })] }, 'G4'), 'completion is manual'), 'creating a milestone already completed is refused');
  ok(bad(run({ milestones: [{ id: 'm4done', updatedAt: 2000, deleted: true }] }, 'G4'), 'cannot be deleted'), 'deleting a completed milestone is refused');
  ok(run({ milestones: [M('m4done', 'G4', { updatedAt: 2000, completed: true, notes: 'x' })] }, 'G4').ok, 'editing a completed milestone without changing completion passes');
  ok(run({ milestones: [M('m4', 'G4', { updatedAt: 2000, completed: true })] }, null, true).ok, 'admin may change completion');

  // runes
  ok(bad(run({ runes: [{ id: 'rune_Fehu', updatedAt: 2000 }] }, 'G4'), 'runes'), 'goal runs may not touch runes');
  ok(run({ runes: [{ id: 'rune_Fehu', updatedAt: 2000 }] }, null, true).ok, 'admin may touch runes');

  // hygiene
  ok(bad(run({ tasks: [T('t4', 'G4', { updatedAt: 2000 }), T('t4', 'G4', { updatedAt: 3000 })] }, 'G4'), 'appears twice'), 'duplicate ids are refused');
  ok(bad(run({ tasks: [{ name: 'x', goal: 'G4', updatedAt: 2000 }] }, 'G4'), 'needs an id'), 'missing id is refused');
  ok(bad(run({ tasks: [T('t4', 'G4', { updatedAt: undefined })] }, 'G4'), 'updatedAt'), 'missing updatedAt is refused');
  ok(bad(run({ tasks: [T('t4', 'G4', { updatedAt: null })] }, 'G4'), 'updatedAt'), 'null updatedAt is refused');
  ok(bad(run({ tasks: [T('t4', 'G4', { updatedAt: 1000 })] }, 'G4'), 'not newer'), 'an updatedAt that would lose the merge is refused');
  ok(bad(run({ tasks: [{ id: 'nope', updatedAt: 2000, deleted: true }] }, 'G4'), 'does not exist'), 'tombstone for an unknown id is refused');

  // stale-read protection
  ok(run({ tasks: [T('t4', 'G4', { updatedAt: 2000, baseUpdatedAt: 1000 })] }, 'G4').ok, 'matching baseUpdatedAt passes');
  ok(bad(run({ tasks: [T('t4', 'G4', { updatedAt: 2000, baseUpdatedAt: 900 })] }, 'G4'), 'changed since you read it'), 'stale baseUpdatedAt is refused');
  ok(bad(run({ tasks: [T('new1', 'G4', { updatedAt: 2000, baseUpdatedAt: 1000 })] }, 'G4'), 'does not exist'), 'baseUpdatedAt on a new record is refused');
  const noBase = run({ tasks: [T('t4', 'G4', { updatedAt: 2000 })] }, 'G4');
  ok(noBase.ok && noBase.warnings.length === 1, 'missing baseUpdatedAt warns but passes');
  ok(run({ tasks: [T('new1', 'G4', { updatedAt: 2000 })] }, 'G4').warnings.length === 0, 'new records do not warn');

  // all or nothing: one bad entry refuses the whole run
  const mixed = run({ tasks: [T('t4', 'G4', { updatedAt: 2000 }), T('t1', 'G1', { updatedAt: 2000 })] }, 'G4');
  ok(!mixed.ok && mixed.violations.length > 0 && mixed.violations.every(v => v.includes('task t1')), 'one bad entry among good ones fails the run and names only the bad one');

  // admin
  ok(run({ tasks: [T('t1', 'G1', { updatedAt: 2000 }), T('t4', 'G4', { updatedAt: 2000 })] }, null, true).ok, 'admin may touch any goal');
  ok(bad(run({ tasks: [T('t1', 'G1', { updatedAt: 1000 })] }, null, true), 'not newer'), 'admin still gets the hygiene checks');
  ok(!run({ tasks: [] }, null, false).ok, 'no goal and no admin is refused');
  ok(!run({ tasks: [] }, 'G7', false).ok, 'invalid goal is refused');
  ok(run({}, 'G4').ok, 'empty change set passes');

  // argument parsing
  ok(parseScopeArgs(['c.json', '--goal', 'G4']).goal === 'G4', 'parses --goal G4');
  ok(parseScopeArgs(['--goal=G2', 'c.json']).goal === 'G2', 'parses --goal=G2 in any order');
  ok(parseScopeArgs(['c.json', '--admin']).admin === true, 'parses --admin');
  ok(parseScopeArgs(['c.json']).error, 'no scope is an error');
  ok(parseScopeArgs(['c.json', '--goal', 'G5']).error, 'bad goal is an error');
  ok(parseScopeArgs(['c.json', '--goal', 'G1', '--admin']).error, 'goal plus admin is an error');
  ok(parseScopeArgs(['--goal', 'G1']).error, 'missing changes file is an error');
  ok(parseScopeArgs(['c.json', '--goal']).error, '--goal without a value is an error');
  ok(parseScopeArgs(['c.json', '--wat']).error, 'unknown option is an error');

  // ── end to end: the real CLI against a throwaway git origin ──
  const hasGit = spawnSync('git', ['--version']).status === 0;
  if (!hasGit) {
    console.log('note: git not found, skipping the publish CLI end-to-end tests');
  } else {
    const tmp = mkdtempSync(join(tmpdir(), 'forge-e2e-'));
    const origin = join(tmp, 'origin.git');
    const work = join(tmp, 'work');
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    mkdirSync(origin); git(origin, 'init', '--bare', '-b', 'main');
    mkdirSync(work);
    cpSync(join(root, 'lib'), join(work, 'lib'), { recursive: true });
    cpSync(join(root, 'tools'), join(work, 'tools'), { recursive: true });
    const fixture = {
      version: 1, lastUpdated: '2026-01-01T00:00:00.000Z', updatedBy: 'Forge',
      tasks: [
        { id: 'a1', name: 'G1 task', goal: 'G1', status: 'todo', updatedAt: 1000, createdAt: 1000 },
        { id: 'a4', name: 'G4 task', goal: 'G4', status: 'todo', updatedAt: 1000, createdAt: 1000 },
      ],
      milestones: [{ id: 'ms4', name: 'G4 ms', goal: 'G4', completed: false, updatedAt: 1000, createdAt: 1000 }],
      runes: [],
    };
    writeFileSync(join(work, 'forge-sync.json'), JSON.stringify(fixture));
    git(work, 'init', '-b', 'main'); git(work, 'add', '-A'); git(work, 'commit', '-m', 'fixture');
    git(work, 'remote', 'add', 'origin', origin); git(work, 'push', 'origin', 'main');

    const publish = (changes, ...flags) => {
      const f = join(tmp, 'changes.json');
      writeFileSync(f, JSON.stringify(changes));
      return spawnSync('node', [join(work, 'tools', 'claude-publish.mjs'), f, ...flags], { encoding: 'utf8' });
    };

    const good = publish({ tasks: [{ id: 'a4', name: 'G4 task edited', goal: 'G4', status: 'in-progress', updatedAt: 5000, baseUpdatedAt: 1000 }] }, '--goal', 'G4');
    ok(good.status === 0, 'e2e: own-goal publish succeeds');
    const out = good.status === 0 ? JSON.parse(good.stdout) : { tasks: [] };
    ok(out.updatedBy === 'Claude:G4', 'e2e: output is stamped with the goal');
    ok(out.tasks.find(t => t.id === 'a4')?.name === 'G4 task edited', 'e2e: the edit is in the merged file');
    ok(out.tasks.find(t => t.id === 'a1')?.name === 'G1 task', 'e2e: other goals pass through untouched');
    ok(out.tasks.length === 2 && out.milestones.length === 1, 'e2e: nothing was lost');

    const refused = publish({ tasks: [{ id: 'a1', name: 'hijack', goal: 'G1', updatedAt: 5000 }] }, '--goal', 'G4');
    ok(refused.status === 2, 'e2e: cross-goal publish exits 2');
    ok(refused.stdout === '', 'e2e: a refusal writes nothing to stdout');
    ok(refused.stderr.includes('REFUSED') && refused.stderr.includes('belongs to G1'), 'e2e: the refusal says why');

    const adminRun = publish({ tasks: [{ id: 'a1', name: 'repaired', goal: 'G1', updatedAt: 5000 }] }, '--admin');
    ok(adminRun.status === 0 && JSON.parse(adminRun.stdout).updatedBy === 'Claude:admin', 'e2e: admin publish works and is stamped');

    const noScope = publish({ tasks: [] });
    ok(noScope.status === 1 && noScope.stdout === '', 'e2e: running without a scope is refused');

    // the phone pushes to origin; the next publish must build on it, not on the old file
    const phone = JSON.parse(JSON.stringify(fixture));
    phone.tasks[1].name = 'phone edit'; phone.tasks[1].updatedAt = 3000;
    writeFileSync(join(work, 'forge-sync.json'), JSON.stringify(phone));
    git(work, 'commit', '-am', 'phone push'); git(work, 'push', 'origin', 'main');
    const stale = publish({ tasks: [{ id: 'a4', name: 'built from old read', goal: 'G4', updatedAt: 6000, baseUpdatedAt: 1000 }] }, '--goal', 'G4');
    ok(stale.status === 2 && stale.stderr.includes('changed since you read it'), 'e2e: a stale read of a record the phone changed is refused');
    const fresh = publish({ tasks: [{ id: 'a4', name: 'built from new read', goal: 'G4', updatedAt: 6000, baseUpdatedAt: 3000 }] }, '--goal', 'G4');
    ok(fresh.status === 0 && JSON.parse(fresh.stdout).tasks.find(t => t.id === 'a4').name === 'built from new read', 'e2e: a fresh read publishes');
  }
}

// ══ 9. Commentary log (tools/log-guard.mjs + claude-log.mjs) ══
{
  const { checkEntries, buildAppended, appendOnly, parseLogArgs, parseLog, logPath, LOG_DIR, MAX_TEXT, GOALS: LOG_GOALS } =
    await import(pathToFileURL(join(root, 'tools', 'log-guard.mjs')).href);

  ok(JSON.stringify(LOG_GOALS) === JSON.stringify(GOALS), 'log guard goal list matches the model');
  ok(logPath('G2') === 'commentary/G2.jsonl' && LOG_DIR === 'commentary', 'each goal has its own file under commentary/');

  const NOW = Date.parse('2026-12-18T20:00:00Z');
  const current = {
    tasks: [{ id: 'f1', goal: 'G2' }, { id: 'g1task', goal: 'G1' }, { id: 'nogoal' }, { id: 'dead', goal: 'G2', deleted: true }],
    milestones: [{ id: 'ms1', goal: 'G2' }],
  };
  const E = (over = {}) => ({ goal: 'G2', date: '2026-12-18', text: 'Robbie started a hangout unprompted', ...over });
  const run = (entries, over = {}) => checkEntries({ entries, existingText: '', current, goal: 'G2', now: NOW, ...over });
  const bad = (r, text) => !r.ok && r.violations.some(v => v.includes(text));

  // good entries
  const g = run([E()]);
  ok(g.ok && g.lines.length === 1, 'a minimal entry passes');
  const rec = JSON.parse(g.lines[0]);
  ok(rec.id === `c_G2_${NOW}` && rec.ts === NOW && rec.by === 'Claude:G2', 'id, ts and by are set by the tool');
  ok(JSON.stringify(Object.keys(rec)) === JSON.stringify(['id', 'ts', 'date', 'goal', 'by', 'text']), 'a minimal entry carries only the base fields, in a stable order');
  ok(!g.lines[0].includes('\n'), 'each entry is exactly one line');
  const full = run([E({ ref: 'f1', topic: 'reliable', who: 'Robbie', counts: true, text: '  padded  ' })]);
  const fr = full.ok ? JSON.parse(full.lines[0]) : {};
  ok(full.ok && fr.ref === 'f1' && fr.topic === 'reliable' && fr.who === 'Robbie' && fr.counts === true, 'optional fields are kept');
  ok(fr.text === 'padded', 'text is trimmed');
  ok(run([E({ ref: 'ms1' })]).ok, 'a milestone can be a ref');
  ok(run([E({ counts: false })]).ok, 'counts: false is allowed');
  ok(JSON.parse(run([E({ text: 'line one\nline two "quoted"' })]).lines[0]).text === 'line one\nline two "quoted"', 'newlines and quotes in text survive and stay one line');
  const two = run([E({ text: 'a' }), E({ text: 'b' })]);
  ok(two.ok && new Set(two.lines.map(l => JSON.parse(l).id)).size === 2, 'several entries in one run get distinct ids');
  ok(JSON.parse(run([E()], { admin: true }).lines[0]).by === 'Claude:admin', '--admin stamps the entry as admin');

  // goal scope
  ok(bad(run([E({ goal: 'G1' })]), "writes G2's log"), 'an entry for another goal is refused');
  ok(bad(run([E({ goal: undefined })]), 'explicit goal'), 'an entry without a goal is refused');
  ok(bad(run([E({ goal: 'G9' })]), 'explicit goal'), 'an invalid goal is refused');
  const mixed = run([E({ text: 'ok one' }), E({ goal: 'G3', text: 'wrong goal' })]);
  ok(!mixed.ok && mixed.violations.length === 1 && mixed.violations[0].startsWith('entry 2'), 'one bad entry fails the run and names only the bad one');
  ok(!checkEntries({ entries: [E()], current, goal: 'G7', now: NOW }).ok, 'an invalid run goal is refused');

  // dates
  ok(bad(run([E({ date: '2026-02-30' })]), 'real calendar date'), 'an impossible date is refused');
  ok(bad(run([E({ date: '12/18/2026' })]), 'YYYY-MM-DD'), 'a non-ISO date is refused');
  ok(bad(run([E({ date: undefined })]), 'date'), 'a missing date is refused');
  ok(bad(run([E({ date: '2027-01-05' })]), 'future'), 'a date in the future is refused');
  ok(run([E({ date: '2026-12-19' })]).ok, 'tomorrow is allowed (time-zone slack)');
  ok(run([E({ date: '2026-08-01' })]).ok, 'a past date is allowed (backfilling evidence)');

  // text and short fields
  ok(bad(run([E({ text: '' })]), 'text is required'), 'empty text is refused');
  ok(bad(run([E({ text: '   ' })]), 'text is required'), 'whitespace-only text is refused');
  ok(bad(run([E({ text: undefined })]), 'text is required'), 'missing text is refused');
  ok(bad(run([E({ text: 'x'.repeat(MAX_TEXT + 1) })]), 'limit'), 'over-long text is refused');
  ok(run([E({ text: 'x'.repeat(MAX_TEXT) })]).ok, 'text at the limit passes');
  ok(bad(run([E({ who: '' })]), 'who'), 'an empty who is refused');
  ok(bad(run([E({ topic: 'x'.repeat(61) })]), 'topic'), 'an over-long topic is refused');
  ok(bad(run([E({ counts: 'yes' })]), 'counts'), 'a non-boolean counts is refused');

  // authors cannot set tool-owned fields or invent new ones
  ok(bad(run([E({ id: 'mine' })]), 'unknown field "id"'), 'an author-supplied id is refused');
  ok(bad(run([E({ ts: 1 })]), 'unknown field "ts"'), 'an author-supplied ts is refused');
  ok(bad(run([E({ by: 'Claude:G1' })]), 'unknown field "by"'), 'an author-supplied by is refused');
  ok(bad(run([E({ mood: 'x' })]), 'unknown field'), 'an unknown field is refused');
  ok(bad(run(['just text']), 'must be an object'), 'a non-object entry is refused');
  ok(!run([]).ok && !run(undefined).ok && !run({}).ok, 'an empty or missing entries list is refused');

  // refs
  ok(bad(run([E({ ref: 'nope' })]), 'not a live task or milestone'), 'a ref that does not exist is refused');
  ok(bad(run([E({ ref: 'dead' })]), 'not a live task or milestone'), 'a ref to a tombstone is refused');
  ok(bad(run([E({ ref: '' })]), 'ref'), 'an empty ref is refused');
  const cross = run([E({ ref: 'g1task' })]);
  ok(cross.ok && cross.warnings.some(w => w.includes('belongs to G1')), 'a ref to another goal passes with a warning (commentary may mention it)');
  ok(run([E({ ref: 'nogoal' })]).warnings.some(w => w.includes('belongs to G1')), 'a goal-less ref counts as G1 for the warning');

  // existing log: dedupe, corrections, odd files
  const prior = [
    { id: 'c_G2_1', ts: 1, date: '2026-12-11', goal: 'G2', by: 'Claude:G2', text: 'earlier note' },
    { id: 'c_G2_2', ts: 2, date: '2026-12-12', goal: 'G2', by: 'Claude:G2', text: 'another' },
  ];
  const priorText = prior.map(r => JSON.stringify(r)).join('\n') + '\n';
  ok(bad(run([E({ date: '2026-12-11', text: 'earlier note' })], { existingText: priorText }), 'already logged'), 'repeating an existing entry is refused (a retried run does not double up)');
  ok(run([E({ date: '2026-12-12', text: 'earlier note' })], { existingText: priorText }).ok, 'the same text on another date is a new entry');
  ok(bad(run([E({ text: 'twice' }), E({ text: 'twice' })]), 'already logged'), 'a repeat inside one run is refused');
  ok(run([E({ corrects: 'c_G2_1', text: 'correction: it was the 12th' })], { existingText: priorText }).ok, 'a correction pointing at an existing entry passes');
  ok(bad(run([E({ corrects: 'c_G2_99' })], { existingText: priorText }), 'corrects'), 'a correction of an unknown id is refused');
  ok(bad(run([E({ corrects: 'c_G2_1' })]), 'corrects'), 'a correction in an empty log is refused');
  const odd = run([E({ text: 'fresh' })], { existingText: priorText + 'not json at all\n[1,2]\n' });
  ok(odd.ok && odd.warnings.length === 2, 'unparsable existing lines warn but do not block new entries');
  ok(parseLog('').records.length === 0 && parseLog(undefined).records.length === 0, 'an empty or missing log parses to nothing');

  // append-only construction
  const added = ['{"a":1}', '{"b":2}'];
  ok(buildAppended('', added) === '{"a":1}\n{"b":2}\n', 'a new log is just the new lines');
  ok(buildAppended('{"x":0}\n', added) === '{"x":0}\n{"a":1}\n{"b":2}\n', 'new lines follow the old ones');
  ok(buildAppended('{"x":0}', added) === '{"x":0}\n{"a":1}\n{"b":2}\n', 'a missing final newline is supplied, the old bytes stay');
  ok(buildAppended(priorText, added).startsWith(priorText), 'the old file is an exact prefix of the new one');
  ok(appendOnly(priorText, buildAppended(priorText, added)), 'appendOnly accepts a true append');
  ok(appendOnly('', buildAppended('', added)), 'appendOnly accepts a first write');
  ok(!appendOnly(priorText, priorText.replace('earlier note', 'edited note') + '{"a":1}\n'), 'appendOnly rejects an edited old line');
  ok(!appendOnly(priorText, priorText.split('\n').slice(1).join('\n') + '{"a":1}\n'), 'appendOnly rejects a dropped old line');
  ok(!appendOnly(priorText, '{"a":1}\n' + priorText), 'appendOnly rejects a line inserted before the old ones');
  ok(!appendOnly(priorText, priorText + '{"a":1}'), 'appendOnly rejects a partial last line');

  // argument parsing
  ok(parseLogArgs(['e.json', '--goal', 'G2']).goal === 'G2', 'parses --goal G2');
  ok(parseLogArgs(['--goal=G3', 'e.json']).goal === 'G3', 'parses --goal=G3 in any order');
  ok(parseLogArgs(['e.json', '--goal', 'G1', '--admin']).admin === true, '--admin is allowed with a goal');
  ok(parseLogArgs(['e.json']).error, 'no goal is an error');
  ok(parseLogArgs(['e.json', '--admin']).error, '--admin alone is an error (it must name whose log)');
  ok(parseLogArgs(['e.json', '--goal', 'G5']).error, 'a bad goal is an error');
  ok(parseLogArgs(['--goal', 'G1']).error, 'a missing entries file is an error');
  ok(parseLogArgs(['e.json', '--wat']).error, 'an unknown option is an error');

  // ── end to end: the real CLI against a throwaway git origin ──
  const hasGit = spawnSync('git', ['--version']).status === 0;
  if (!hasGit) {
    console.log('note: git not found, skipping the log CLI end-to-end tests');
  } else {
    const tmp = mkdtempSync(join(tmpdir(), 'forge-log-e2e-'));
    const origin = join(tmp, 'origin.git');
    const work = join(tmp, 'work');
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    mkdirSync(origin); git(origin, 'init', '--bare', '-b', 'main');
    mkdirSync(work);
    cpSync(join(root, 'tools'), join(work, 'tools'), { recursive: true });
    const fixture = {
      version: 1, lastUpdated: '2026-01-01T00:00:00.000Z', updatedBy: 'Forge',
      tasks: [{ id: 'f26_033', name: 'readiness', goal: 'G2', status: 'todo', updatedAt: 1000 }, { id: 'a4', name: 'G4 task', goal: 'G4', status: 'todo', updatedAt: 1000 }],
      milestones: [], runes: [],
    };
    writeFileSync(join(work, 'forge-sync.json'), JSON.stringify(fixture));
    git(work, 'init', '-b', 'main'); git(work, 'add', '-A'); git(work, 'commit', '-m', 'fixture');
    git(work, 'remote', 'add', 'origin', origin); git(work, 'push', 'origin', 'main');

    const log = (entries, ...flags) => {
      const f = join(tmp, 'entries.json');
      writeFileSync(f, JSON.stringify({ entries }));
      return spawnSync('node', [join(work, 'tools', 'claude-log.mjs'), f, ...flags], { encoding: 'utf8' });
    };
    const land = (r, goal) => { // what Claude does with a good run: write, commit, push
      mkdirSync(join(work, 'commentary'), { recursive: true });
      writeFileSync(join(work, 'commentary', `${goal}.jsonl`), r.stdout);
      git(work, 'add', '-A'); git(work, 'commit', '-m', `[${goal}] log`); git(work, 'push', 'origin', 'main');
    };

    const first = log([E({ ref: 'f26_033', who: 'Robbie', topic: 'reliable', counts: true })], '--goal', 'G2');
    ok(first.status === 0, 'e2e: a first entry in a new log succeeds');
    ok(first.stdout.split('\n').filter(Boolean).length === 1 && first.stdout.endsWith('\n'), 'e2e: the output is one entry, newline-terminated');
    ok(JSON.parse(first.stdout.trim()).by === 'Claude:G2', 'e2e: the entry is stamped with its goal');
    land(first, 'G2');

    const second = log([E({ date: '2026-12-19', text: 'a second observation' })], '--goal', 'G2');
    ok(second.status === 0, 'e2e: a second run appends');
    const lines = second.stdout.split('\n').filter(Boolean);
    ok(lines.length === 2 && lines[0] === first.stdout.trim(), 'e2e: the first entry comes through byte-for-byte');
    ok(JSON.parse(lines[1]).text === 'a second observation', 'e2e: the new entry is last');
    ok(JSON.parse(lines[1]).id !== JSON.parse(lines[0]).id, 'e2e: ids stay distinct across runs');

    const firstId = JSON.parse(first.stdout.trim()).id;
    const fix = log([E({ date: '2026-12-19', text: 'correction: the meetup was the 12th', corrects: firstId })], '--goal', 'G2');
    ok(fix.status === 0, 'e2e: a correction against the live log passes');

    const dup = log([E({ ref: 'f26_033', who: 'Robbie', topic: 'reliable', counts: true })], '--goal', 'G2');
    ok(dup.status === 2 && dup.stdout === '' && dup.stderr.includes('already logged'), 'e2e: re-running a landed entry is refused with nothing on stdout');

    const wrong = log([E({ goal: 'G4' })], '--goal', 'G2');
    ok(wrong.status === 2 && wrong.stdout === '' && wrong.stderr.includes('REFUSED') && wrong.stderr.includes("writes G2's log"), 'e2e: another goal\'s entry is refused and says why');

    const ghost = log([E({ ref: 'nope' })], '--goal', 'G2');
    ok(ghost.status === 2 && ghost.stderr.includes('not a live task'), 'e2e: a ref that is not in forge-sync.json is refused');

    const noScope = log([E()]);
    ok(noScope.status === 1 && noScope.stdout === '', 'e2e: running without a goal is refused');

    const adm = log([E({ date: '2026-12-20', text: 'coach note' })], '--goal', 'G2', '--admin');
    ok(adm.status === 0 && adm.stdout.trim().split('\n').pop().includes('Claude:admin'), 'e2e: an admin run is stamped admin');

    // another goal's log is independent, and G2 entries do not leak into it
    const g4 = log([E({ goal: 'G4', text: 'g4 note', ref: 'a4' })], '--goal', 'G4');
    ok(g4.status === 0 && g4.stdout.trim().split('\n').length === 1, 'e2e: a different goal starts its own log');

    // a hand-edited (newline-less) log is still appended to without touching old bytes
    writeFileSync(join(work, 'commentary', 'G3.jsonl'), '{"id":"hand","text":"hand written"}');
    git(work, 'add', '-A'); git(work, 'commit', '-m', 'hand file'); git(work, 'push', 'origin', 'main');
    const g3 = log([E({ goal: 'G3', text: 'after a hand edit' })], '--goal', 'G3');
    ok(g3.status === 0 && g3.stdout.startsWith('{"id":"hand","text":"hand written"}\n'), 'e2e: a log missing its final newline is still appended safely');
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
