import { useState, useEffect, useCallback, Component, useRef } from 'react';
import {
  View, Text, StatusBar, StyleSheet, FlatList, TextInput,
  TouchableOpacity, ScrollView, Alert, BackHandler,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { COLORS, FONTS, GOAL_COLORS } from './lib/theme';
import { fmtGreekLong, todayISO } from './lib/constants';
import {
  taskById, childrenOf, topLevelTasks, subtaskProgress, isBlocked,
  sortTasksForList, SORT_MODES, SORT_LABELS, searchTasks,
  applyFilters, sanitizeFilters, filterCount, DEFAULT_FILTERS,
  sanitizeMsFilters, MS_DEFAULT_FILTERS,
} from './lib/selectors';
import { GOALS, newTask, newMilestone } from './lib/model';
import {
  initDatabase, getAllTasks, saveTask, saveTasks, deleteTask,
  getAllMilestones, saveMilestone, saveMilestones, deleteMilestone,
  getAllRunes, saveRune, saveRunes, ensureRunesSeeded,
  getSetting, setSetting,
} from './lib/storage';
import { fetchSyncFile, mergeSyncFile } from './lib/sync';
import TaskRow from './components/TaskRow';
import TaskEditor from './components/TaskEditor';
import MilestoneEditor from './components/MilestoneEditor';
import SettingsPanel from './components/SettingsPanel';
import KanbanView from './components/KanbanView';
import CalendarView from './components/CalendarView';
import DashboardView from './components/DashboardView';
import RunesView from './components/RunesView';
import SectionSidebar from './components/SectionSidebar';
import SectionDetailView from './components/SectionDetailView';
import FilterBar from './components/FilterBar';
import { requestNotificationPermissions, refreshAllNotifications } from './lib/notifications';

// ─── ErrorBoundary: crashes render on-screen, never a silent kick-out ───
class ErrorBoundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error('Render crash:', err, info); }
  render() {
    if (this.state.err) {
      return (
        <ScrollView style={{ flex: 1, backgroundColor: '#16120e', padding: 20, paddingTop: 60 }}>
          <Text style={{ color: '#c9a84c', fontSize: 18, marginBottom: 12 }}>Render error</Text>
          <Text style={{ color: '#ede4d4', fontFamily: 'monospace', fontSize: 12, marginBottom: 16 }}>
            {String(this.state.err?.message || this.state.err)}
          </Text>
          <Text style={{ color: '#8a7a62', fontSize: 11, fontFamily: 'monospace' }}>
            {String(this.state.err?.stack || '').slice(0, 2000)}
          </Text>
          <TouchableOpacity
            onPress={() => this.setState({ err: null })}
            style={{ marginTop: 24, padding: 12, borderWidth: 1, borderColor: '#3e3628', borderRadius: 4, alignItems: 'center' }}
          >
            <Text style={{ color: '#c4b49a', fontFamily: 'monospace', fontSize: 11, letterSpacing: 2 }}>RETRY</Text>
          </TouchableOpacity>
        </ScrollView>
      );
    }
    return this.props.children;
  }
}

const VIEWS = [
  { id: 'list',     label: 'LIST' },
  { id: 'board',    label: 'BOARD' },
  { id: 'calendar', label: 'CAL' },
  { id: 'dash',     label: 'DASH' },
  { id: 'runes',    label: 'ᛟ' },
];

function AppContent() {
  const insets = useSafeAreaInsets();
  const [tasks, setTasks] = useState([]);
  const [ready, setReady] = useState(false);
  const [viewMode, setViewMode] = useState('list');
  const [draft, setDraft] = useState('');
  const [draftGoal, setDraftGoal] = useState('G1');
  const [syncing, setSyncing] = useState(false);
  const [editing, setEditing] = useState(null); // { task, isNew }
  const [milestones, setMilestones] = useState([]);
  const [runes, setRunes] = useState([]);
  const [msEditing, setMsEditing] = useState(null); // { ms, isNew }
  const [showSettings, setShowSettings] = useState(false);
  const [sortBy, setSortBy] = useState('due');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [showSections, setShowSections] = useState(false);
  const [activeSectionKey, setActiveSectionKey] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [msFilters, setMsFilters] = useState(MS_DEFAULT_FILTERS);
  const [msSortBy, setMsSortBy] = useState('due');

  const today = todayISO();

  // Notification refresh is a cancel-all + reschedule of up to 48 alarms, so
  // it is debounced rather than run on every reload().
  const notifyTimer = useRef(null);
  const scheduleNotifyRefresh = useCallback(() => {
    if (notifyTimer.current) clearTimeout(notifyTimer.current);
    notifyTimer.current = setTimeout(() => {
      refreshAllNotifications().catch(e =>
        console.warn('[Forge] notification refresh failed:', e?.message));
    }, 2000);
  }, []);

  const reload = useCallback(async () => {
    const [t, m, r] = await Promise.all([getAllTasks(), getAllMilestones(), getAllRunes()]);
    setTasks(t);
    setMilestones(m);
    setRunes(r);
    scheduleNotifyRefresh();
  }, [scheduleNotifyRefresh]);

  const runSync = useCallback(async (quiet = false) => {
    setSyncing(true);
    try {
      const file = await fetchSyncFile({ token: await getSetting('syncToken') });
      if (!file) {
        if (!quiet) Alert.alert('Sync', 'No sync file found. If the repo is private, save a token in Settings.');
        return;
      }
      const [local, localMs, localRunes] = await Promise.all([
        getAllTasks({ includeDeleted: true }),
        getAllMilestones({ includeDeleted: true }),
        getAllRunes({ includeDeleted: true }),
      ]);
      const { changed, milestones: msRes, runes: runeRes, report } = mergeSyncFile(local, file, localMs, localRunes);
      if (changed.length > 0) await saveTasks(changed);
      if (msRes.changed.length > 0) await saveMilestones(msRes.changed);
      if (runeRes.changed.length > 0) await saveRunes(runeRes.changed);
      if (changed.length > 0 || msRes.changed.length > 0 || runeRes.changed.length > 0) await reload();
      if (!quiet) {
        const msLine = report.milestones.total > 0
          ? `\nMilestones: ${report.milestones.inserted} new · ${report.milestones.updated} updated · ${report.milestones.deletedApplied} removed`
          : '';
        Alert.alert(
          'Sync complete',
          `${report.inserted} new · ${report.updated} updated · ` +
          `${report.deletedApplied} removed\n` +
          `${report.localWon} local kept · ${report.skipped} skipped` + msLine
        );
      }
    } catch (e) {
      if (!quiet) Alert.alert('Sync failed', String(e?.message || e));
      else console.log('[Forge] Launch sync skipped:', e?.message);
    } finally {
      setSyncing(false);
    }
  }, [reload]);

  useEffect(() => {
    (async () => {
      try {
        await initDatabase();
        await ensureRunesSeeded();
        await requestNotificationPermissions();
        await reload();
        try {
          const raw = await getSetting('listFilters');
          if (raw) setFilters(sanitizeFilters(JSON.parse(raw)));
        } catch (e) {
          console.warn('Filter settings load failed, using defaults', e);
        }
        try {
          const rawMs = await getSetting('dashMsFilters');
          if (rawMs) setMsFilters(sanitizeMsFilters(JSON.parse(rawMs)));
        } catch (e) {
          console.warn('Dashboard milestone filter settings load failed, using defaults', e);
        }
      } catch (e) {
        console.warn('Init failed', e);
      } finally {
        setReady(true);
      }
      await runSync(true);
    })();
  }, []);

  // Android hardware back: walk the overlay stack in the same order the
  // on-screen ‹ BACK / ✕ controls do, rather than exiting the app from
  // whatever layer happens to be on top. `editing` is checked before
  // `msEditing` because a task can now be opened FROM a milestone (stacked
  // on top of it) — back must close the top layer first, not the one
  // underneath it.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (editing) { setEditing(null); return true; }
      if (msEditing) { setMsEditing(null); return true; }
      if (activeSectionKey !== null) { setActiveSectionKey(null); return true; }
      if (showSections) { setShowSections(false); return true; }
      return false;
    });
    return () => sub.remove();
  }, [msEditing, editing, activeSectionKey, showSections]);

  // Filters are on-device UI preference (like the sync token and notify
  // settings) — persisted to the settings table, never synced via
  // forge-sync.json.
  const updateFilters = useCallback((next) => {
    const clean = sanitizeFilters(next);
    setFilters(clean);
    setSetting('listFilters', JSON.stringify(clean)).catch((e) =>
      console.warn('Filter settings save failed', e)
    );
  }, []);

  // Dashboard milestone filters are also an on-device UI preference, never
  // synced via forge-sync.json — same discipline as updateFilters above.
  // Sort mode (msSortBy) deliberately is NOT persisted, matching the task
  // List view's sortBy, which also resets to its default each launch.
  const updateMsFilters = useCallback((next) => {
    const clean = sanitizeMsFilters(next);
    setMsFilters(clean);
    setSetting('dashMsFilters', JSON.stringify(clean)).catch((e) =>
      console.warn('Dashboard milestone filter settings save failed', e)
    );
  }, []);

  const addTask = useCallback(async () => {
    const name = draft.trim();
    if (!name) return;
    await saveTask(newTask({ name, goal: draftGoal }));
    setDraft('');
    await reload();
  }, [draft, draftGoal, reload]);

  const toggleDone = useCallback(async (task) => {
    // A retired task is closed history; the checkbox must not silently
    // convert it to "done". Restore it from the hold menu instead.
    if (task.status === 'retired') return;
    const done = task.status !== 'done';
    await saveTask({
      ...task,
      status: done ? 'done' : 'todo',
      completedAt: done ? today : '',
      updatedAt: Date.now(),
    });
    await reload();
  }, [reload, today]);

  const moveTask = useCallback(async (task, newStatus) => {
    await saveTask({
      ...task,
      status: newStatus,
      completedAt: newStatus === 'done' ? today : '',
      updatedAt: Date.now(),
    });
    await reload();
  }, [reload, today]);

  const openEditor = useCallback((task) => setEditing({ task, isNew: false }), []);

  const createSubtask = useCallback(async (parentId, name, goal) => {
    await saveTask(newTask({ name, goal, parentId }));
    await reload();
  }, [reload]);

  const toggleRuneEarned = useCallback(async (rune) => {
    const earned = !rune.earned;
    await saveRune({ ...rune, earned, earnedAt: earned ? today : '', updatedAt: Date.now() });
    await reload();
  }, [reload, today]);

  const openMilestone = useCallback((ms) => setMsEditing({ ms, isNew: false }), []);
  const startNewMilestone = useCallback(() => setMsEditing({ ms: newMilestone(), isNew: true }), []);

  const handleSaveMilestone = useCallback(async (final) => {
    await saveMilestone(final);
    await reload();
    setMsEditing(null);
  }, [reload]);

  const handleDeleteMilestone = useCallback(async (id) => {
    await deleteMilestone(id);
    await reload();
    setMsEditing(null);
  }, [reload]);

  const toggleMilestone = useCallback(async (ms) => {
    const completed = !ms.completed;
    await saveMilestone({
      ...ms,
      completed,
      completedAt: completed ? today : '',
      updatedAt: Date.now(),
    });
    await reload();
  }, [reload, today]);
  const startNewForDate = useCallback((iso) => {
    setEditing({ task: newTask({ dueDate: iso, goal: draftGoal }), isNew: true });
  }, [draftGoal]);

  const handleSaveTask = useCallback(async (final) => {
    await saveTask(final);
    await reload();
    setEditing(null);
  }, [reload]);

  const handleDeleteTask = useCallback(async (id) => {
    await deleteTask(id);
    await reload();
    setEditing(null);
  }, [reload]);

  // One-tap viability flag (the reason gets picked later, in the editor). A
  // flagged task drops out of overdue/notifications and onto the WA worklist.
  const toggleFlag = useCallback(async (task) => {
    const raising = !task.flag;
    await saveTask({
      ...task,
      flag: raising ? 'flagged' : '',
      flagDate: raising ? today : '',
      updatedAt: Date.now(),
    });
    await reload();
  }, [reload, today]);

  const restoreTask = useCallback(async (task) => {
    await saveTask({ ...task, status: 'todo', flag: '', flagDate: '', updatedAt: Date.now() });
    await reload();
  }, [reload]);

  // Long-press menu: Cancel / Flag-or-Unflag (Restore, if retired) / Delete.
  const taskActions = useCallback((task) => {
    const retired = task.status === 'retired';
    Alert.alert(
      task.name,
      retired
        ? 'Retired — restore it to the To Do list, or delete it.'
        : task.flag
          ? 'Flagged for the weekly viability review.'
          : 'Flag it for the weekly viability review, or delete it.',
      [
        { text: 'Cancel', style: 'cancel' },
        retired
          ? { text: 'Restore', onPress: () => restoreTask(task) }
          : { text: task.flag ? 'Unflag' : 'Flag', onPress: () => toggleFlag(task) },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => { await deleteTask(task.id); await reload(); },
        },
      ],
    );
  }, [reload, toggleFlag, restoreTask]);

  const cycleDraftGoal = () => {
    const idx = GOALS.indexOf(draftGoal);
    setDraftGoal(GOALS[(idx + 1) % GOALS.length]);
  };

  const byId = taskById(tasks);
  const childMap = childrenOf(tasks);
  const topTasks = topLevelTasks(tasks);
  const isSearching = searchQuery.trim().length > 0;
  const listSource = isSearching ? searchTasks(tasks, searchQuery) : topTasks;
  const filtered = applyFilters(listSource, filters);

  const sorted = sortTasksForList(filtered, sortBy);

  if (!ready) {
    return <View style={[styles.container, { paddingTop: insets.top }]} />;
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.bgDeep} />

      <View style={styles.header}>
        <View>
          <Text style={styles.title}>THE FORGE</Text>
          <Text style={styles.subtitle}>{fmtGreekLong(today)}</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity onPress={() => setShowSections(true)} style={styles.syncBtn}>
            <Text style={styles.syncBtnText}>☰</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => runSync(false)}
            disabled={syncing}
            style={[styles.syncBtn, syncing && { opacity: 0.4 }]}
          >
            <Text style={styles.syncBtnText}>{syncing ? 'SYNCING…' : '⟳ SYNC'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setShowSettings(true)} style={styles.syncBtn}>
            <Text style={styles.syncBtnText}>⚙</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.viewToggle}>
        {VIEWS.map(v => (
          <TouchableOpacity
            key={v.id}
            onPress={() => setViewMode(v.id)}
            style={[styles.viewChip, viewMode === v.id && styles.viewChipActive]}
          >
            <Text style={[styles.viewChipText, viewMode === v.id && { color: COLORS.accent }]}>
              {v.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {viewMode === 'list' && (
        <>
          <View style={styles.listControls}>
            <View style={styles.searchWrap}>
              <Text style={styles.searchIcon}>⌕</Text>
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search tasks…"
                placeholderTextColor={COLORS.textFaint}
                style={styles.searchInput}
                returnKeyType="search"
              />
              {isSearching && (
                <TouchableOpacity
                  onPress={() => setSearchQuery('')}
                  hitSlop={{ top: 10, bottom: 10, left: 8, right: 10 }}
                >
                  <Text style={styles.searchClear}>✕</Text>
                </TouchableOpacity>
              )}
            </View>

            <View style={styles.sortWrap}>
              <TouchableOpacity
                onPress={() => setSortMenuOpen(o => !o)}
                style={styles.sortTrigger}
              >
                <Text style={styles.sortTriggerText}>
                  SORT: {SORT_LABELS[sortBy].toUpperCase()} {sortMenuOpen ? '▴' : '▾'}
                </Text>
              </TouchableOpacity>
              {sortMenuOpen && (
                <View style={styles.sortMenu}>
                  {SORT_MODES.map(mode => (
                    <TouchableOpacity
                      key={mode}
                      onPress={() => { setSortBy(mode); setSortMenuOpen(false); }}
                      style={styles.sortMenuItem}
                    >
                      <Text style={[
                        styles.sortMenuItemText,
                        mode === sortBy && { color: COLORS.accent },
                      ]}>
                        {SORT_LABELS[mode]}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>

            <FilterBar filters={filters} onChange={updateFilters} showGoals />
          </View>

          {(isSearching || filterCount(filters) > 0) && (
            <Text style={styles.resultCount}>
              {sorted.length} result{sorted.length === 1 ? '' : 's'}
              {isSearching ? ` for "${searchQuery.trim()}"` : ''}
              {filterCount(filters) > 0 ? ` · ${filterCount(filters)} filter${filterCount(filters) === 1 ? '' : 's'} active` : ''}
            </Text>
          )}

          <View style={styles.addRow}>
            <TouchableOpacity
              onPress={cycleDraftGoal}
              style={[styles.goalChip, { borderColor: GOAL_COLORS[draftGoal] }]}
            >
              <Text style={[styles.goalChipText, { color: GOAL_COLORS[draftGoal] }]}>
                {draftGoal}
              </Text>
            </TouchableOpacity>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={addTask}
              placeholder="Forge a task…"
              placeholderTextColor={COLORS.textFaint}
              style={styles.input}
              returnKeyType="done"
            />
            <TouchableOpacity onPress={addTask} style={styles.addBtn}>
              <Text style={styles.addBtnText}>＋</Text>
            </TouchableOpacity>
          </View>

          <FlatList
            data={sorted}
            keyExtractor={(t) => t.id}
            contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 24 }}
            renderItem={({ item }) => (
              <TaskRow
                task={item}
                today={today}
                blocked={isBlocked(item, byId)}
                progress={subtaskProgress(item, childMap)}
                onToggleDone={toggleDone}
                onPress={openEditor}
                onLongPress={taskActions}
              />
            )}
            ListEmptyComponent={
              <Text style={styles.empty}>
                {isSearching
                  ? `No tasks match "${searchQuery.trim()}".`
                  : filterCount(filters) > 0
                    ? 'No tasks match the current filters.'
                    : 'Nothing on the anvil. Add a task, or Sync to pull forge-sync.json.'}
              </Text>
            }
          />
          <Text style={styles.hint}>tap = edit · box = done · hold = flag / delete</Text>
        </>
      )}

      {viewMode === 'board' && (
        <KanbanView tasks={tasks} today={today} onEdit={openEditor} onMove={moveTask} />
      )}

      {viewMode === 'calendar' && (
        <CalendarView
          tasks={tasks} milestones={milestones} today={today}
          onEdit={openEditor} onEditMilestone={openMilestone}
          onAddForDate={startNewForDate}
        />
      )}

      {viewMode === 'dash' && (
        <DashboardView
          tasks={tasks} milestones={milestones} today={today}
          onEdit={openEditor} onEditMilestone={openMilestone}
          onToggleMilestone={toggleMilestone} onAddMilestone={startNewMilestone}
          msFilters={msFilters} onMsFiltersChange={updateMsFilters}
          msSortBy={msSortBy} onMsSortByChange={setMsSortBy}
        />
      )}

      {viewMode === 'runes' && (
        <RunesView runes={runes} onToggleEarned={toggleRuneEarned} />
      )}

      {/* MilestoneEditor renders BEFORE TaskEditor so a task opened from a
          milestone (onOpenTask below) stacks visually on top of it, not
          behind it — both carry zIndex:100, so sibling render order is
          what actually decides paint order here. */}
      {msEditing && (
        <MilestoneEditor
          key={msEditing.ms.id}
          milestone={msEditing.ms}
          isNew={msEditing.isNew}
          allTasks={tasks}
          onSave={handleSaveMilestone}
          onDelete={handleDeleteMilestone}
          onClose={() => setMsEditing(null)}
          onOpenTask={(t) => setEditing({ task: t, isNew: false })}
        />
      )}

      {editing && (
        <TaskEditor
          key={editing.task.id}
          task={editing.task}
          isNew={editing.isNew}
          allTasks={tasks}
          onSave={handleSaveTask}
          onDelete={handleDeleteTask}
          onClose={() => setEditing(null)}
          onOpenTask={(t) => setEditing({ task: t, isNew: false })}
          onToggleChild={toggleDone}
          onCreateSubtask={createSubtask}
        />
      )}

      <SectionSidebar
        visible={showSections}
        tasks={tasks}
        milestones={milestones}
        today={today}
        activeKey={activeSectionKey}
        onSelect={(s) => setActiveSectionKey(s.id)}
        onClose={() => setShowSections(false)}
      />

      {activeSectionKey !== null && (
        <SectionDetailView
          sectionKey={activeSectionKey}
          tasks={tasks}
          milestones={milestones}
          today={today}
          filters={filters}
          onFiltersChange={updateFilters}
          onEditTask={openEditor}
          onToggleTask={toggleDone}
          onEditMilestone={openMilestone}
          onToggleMilestone={toggleMilestone}
          onClose={() => setActiveSectionKey(null)}
        />
      )}

      <SettingsPanel visible={showSettings} onClose={() => setShowSettings(false)} onSynced={reload} />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <GestureHandlerRootView style={{ flex: 1 }}>
          <AppContent />
        </GestureHandlerRootView>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bgDeep },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
  },
  title: {
    fontSize: 18,
    fontFamily: FONTS.display,
    letterSpacing: 4,
    color: COLORS.accent,
  },
  subtitle: {
    fontSize: 11,
    fontFamily: FONTS.mono,
    letterSpacing: 1,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  syncBtn: {
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  syncBtnText: {
    fontSize: 10,
    fontFamily: FONTS.mono,
    letterSpacing: 2,
    color: COLORS.textSecondary,
  },
  viewToggle: {
    flexDirection: 'row',
    marginHorizontal: 12,
    marginBottom: 4,
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    overflow: 'hidden',
  },
  viewChip: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    backgroundColor: COLORS.bgSurface,
  },
  viewChipActive: {
    backgroundColor: COLORS.bgElevated,
  },
  viewChipText: {
    fontSize: 9,
    fontFamily: FONTS.mono,
    letterSpacing: 2,
    color: COLORS.textMuted,
  },
  listControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 6,
    gap: 8,
    zIndex: 10,
  },
  searchWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bgSurface,
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    paddingHorizontal: 10,
  },
  searchIcon: {
    fontSize: 13,
    color: COLORS.textFaint,
    marginRight: 6,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 7,
    fontSize: 12,
    color: COLORS.textPrimary,
  },
  searchClear: {
    fontSize: 12,
    color: COLORS.textFaint,
    paddingLeft: 6,
  },
  resultCount: {
    fontSize: 9,
    fontFamily: FONTS.mono,
    letterSpacing: 0.5,
    color: COLORS.textFaint,
    paddingHorizontal: 12,
    paddingTop: 5,
  },
  sortWrap: {
    position: 'relative',
  },
  sortTrigger: {
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: COLORS.bgSurface,
  },
  sortTriggerText: {
    fontSize: 9,
    fontFamily: FONTS.mono,
    letterSpacing: 1,
    color: COLORS.textSecondary,
  },
  sortMenu: {
    position: 'absolute',
    top: 32,
    right: 0,
    backgroundColor: COLORS.bgElevated,
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    paddingVertical: 4,
    minWidth: 130,
    zIndex: 20,
  },
  sortMenuItem: {
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  sortMenuItemText: {
    fontSize: 11,
    fontFamily: FONTS.mono,
    letterSpacing: 1,
    color: COLORS.textSecondary,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 8,
  },
  goalChip: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  goalChipText: {
    fontSize: 11,
    fontFamily: FONTS.mono,
    letterSpacing: 1,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.bgSurface,
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: COLORS.textPrimary,
  },
  addBtn: {
    backgroundColor: COLORS.bgElevated,
    borderWidth: 1,
    borderColor: COLORS.borderMid,
    borderRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  addBtnText: {
    fontSize: 16,
    color: COLORS.accent,
  },
  empty: {
    textAlign: 'center',
    marginTop: 48,
    fontSize: 12,
    fontFamily: FONTS.mono,
    color: COLORS.textFaint,
    paddingHorizontal: 24,
    lineHeight: 20,
  },
  hint: {
    textAlign: 'center',
    fontSize: 9,
    fontFamily: FONTS.mono,
    letterSpacing: 1,
    color: COLORS.textFaint,
    paddingBottom: 6,
  },
});
