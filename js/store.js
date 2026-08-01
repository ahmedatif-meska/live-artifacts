/* ============================================================
   STORE
   In-memory model, derived selectors, the commit pipeline and undo.

   `state` is the render source of truth. Mutations write here first
   (so the UI feels instant) and push to Postgres afterwards; if the
   push fails the board is re-hydrated from the server, which is the
   real source of truth.
   ============================================================ */
import { uid, todayStr, toast } from './util.js';
import { PRIORITY_RANK, UNKNOWN_MEMBER } from './constants.js';

/* ------------------------------------------------------------
   1. STATE
   ------------------------------------------------------------ */
export const state = {
  activeBoardId: null,
  theme: 'light',
  me: null,          // auth user id
  email: null,
  isAdmin: false,
  boards: [],        // { id, name, ownerId, members:[uid], columns, tasks, activity }
  profiles: new Map()
};

export const ui = { page:'home', search:'', priority:'', assignee:'', label:'', due:'', status:'', sort:'manual' };

export const board  = () => state.boards.find(b => b.id === state.activeBoardId) || state.boards[0] || null;
export const task   = id => board()?.tasks.find(t => t.id === id) || null;
export const column = id => board()?.columns.find(c => c.id === id) || null;
export const member = id => state.profiles.get(id) || null;

/** People who can be assigned work on the current board. */
export function boardMembers(){
  const b = board();
  if (!b) return [];
  return b.members.map(id => member(id)).filter(Boolean);
}

/** True when the signed-in user may write to the current board. */
export function canWrite(){
  const b = board();
  if (!b) return false;
  if (state.isAdmin || b.ownerId === state.me) return true;
  return b.memberRoles?.[state.me] !== 'viewer';
}

/* ------------------------------------------------------------
   2. LOCAL PREFERENCES  (per device, never shared)
   ------------------------------------------------------------ */
const PREFS_KEY = 'flowlane:prefs';
export function loadPrefs(){
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    state.theme = p.theme === 'dark' ? 'dark' : 'light';
    if (p.activeBoardId) state.activeBoardId = p.activeBoardId;
  } catch(e){ /* private mode or corrupt value — defaults are fine */ }
}
export function savePrefs(){
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme: state.theme, activeBoardId: state.activeBoardId }));
  } catch(e){}
}

/* ------------------------------------------------------------
   3. DERIVED HELPERS
   ------------------------------------------------------------ */
/** Buckets a column into todo / progress / done for the dashboard. */
export function kindOf(col){
  const cols = board().columns, i = cols.indexOf(col), t = (col.title||'').toLowerCase();
  if (/done|complete|shipped|finish/.test(t)) return 'done';
  if (/progress|doing|review|active/.test(t)) return 'progress';
  if (/to.?do|backlog|todo|inbox|new/.test(t)) return 'todo';
  return i === 0 ? 'todo' : (i === cols.length-1 ? 'done' : 'progress');
}
export const isDone = t => { const c = column(t.colId); return c ? kindOf(c) === 'done' : false; };
export const progressOf = t => t.checklist.length ? Math.round(t.checklist.filter(k=>k.done).length / t.checklist.length * 100) : 0;

export function dueState(t){
  if (!t.due || isDone(t)) return '';
  const diff = (new Date(t.due+'T00:00:00') - new Date(todayStr()+'T00:00:00')) / 864e5;
  if (diff < 0) return 'due-over';
  if (diff <= 2) return 'due-soon';
  return '';
}

/* ------------------------------------------------------------
   4. FILTERING / SORTING
   ------------------------------------------------------------ */
export function matchesFilters(t){
  const q = ui.search.trim().toLowerCase();
  if (q){
    const who = member(t.assignee)?.name.toLowerCase() || '';
    const hay = [t.title, t.desc, who, t.labels.join(' ')].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (ui.priority && t.priority !== ui.priority) return false;
  if (ui.assignee && (t.assignee || 'none') !== ui.assignee) return false;
  if (ui.label && !t.labels.includes(ui.label)) return false;
  if (ui.status && t.colId !== ui.status) return false;
  if (ui.due){
    const today = todayStr();
    if (ui.due === 'none' && t.due) return false;
    if (ui.due !== 'none'){
      if (!t.due) return false;
      const diff = (new Date(t.due+'T00:00:00') - new Date(today+'T00:00:00')) / 864e5;
      if (ui.due === 'overdue' && !(diff < 0)) return false;
      if (ui.due === 'today'   && diff !== 0)  return false;
      if (ui.due === 'week'    && !(diff >= 0 && diff <= 7)) return false;
    }
  }
  return true;
}
/** Manual order comes from the array, which is kept sorted by `position`. */
export function tasksIn(colId){
  let list = board().tasks.filter(t => t.colId === colId && !t.archived && matchesFilters(t));
  const s = ui.sort;
  if (s === 'due')      list = [...list].sort((a,b) => (a.due||'9999').localeCompare(b.due||'9999'));
  if (s === 'priority') list = [...list].sort((a,b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  if (s === 'created')  list = [...list].sort((a,b) => b.createdAt - a.createdAt);
  if (s === 'alpha')    list = [...list].sort((a,b) => a.title.localeCompare(b.title));
  return list;
}
export const filtersActive = () => !!(ui.search || ui.priority || ui.assignee || ui.label || ui.due || ui.status);

/** Keeps the flat arrays in `position` order; filtering preserves relative order. */
export function resort(b = board()){
  if (!b) return;
  b.columns.sort((x, y) => x.position - y.position);
  b.tasks.sort((x, y) => x.position - y.position);
}

/* ------------------------------------------------------------
   5. INJECTED COLLABORATORS
   Keeps this module free of imports from render.js / api.js, which
   would otherwise create an import cycle.
   ------------------------------------------------------------ */
let repaintFn = () => {};
let resyncFn = async () => {};
let activityWriter = null;
let boardSwitchedFn = () => {};

export const setRepaint  = fn => { repaintFn = fn; };
export const setResync   = fn => { resyncFn = fn; };
export const setActivityWriter = fn => { activityWriter = fn; };
export const setBoardSwitched  = fn => { boardSwitchedFn = fn; };
export const repaint = () => repaintFn();
export const resync  = () => resyncFn();
/** Tells the realtime layer to re-point its channel at the new active board. */
export const boardSwitched = () => boardSwitchedFn();

/* ------------------------------------------------------------
   6. RENDER GUARD
   A full innerHTML rebuild would destroy an in-flight drag or an
   open inline rename, so remote updates defer until the user is idle.
   ------------------------------------------------------------ */
let dragging = false;
let pendingRepaint = false;
export const setDragging = v => { dragging = !!v; };
export function isBusy(){
  if (dragging) return true;
  const a = document.activeElement;
  return !!a?.matches?.('[contenteditable="true"]');
}
/** Repaint now, or as soon as the user stops dragging / editing. */
export function safeRepaint(){
  if (isBusy()){ pendingRepaint = true; return; }
  pendingRepaint = false;
  repaintFn();
}
export function flushRepaint(){
  if (pendingRepaint && !isBusy()){ pendingRepaint = false; repaintFn(); }
}

/* ------------------------------------------------------------
   7. ACTIVITY
   Stored as verb / subject / detail rather than HTML: with real
   users writing to a shared table, persisted markup is stored XSS.
   ------------------------------------------------------------ */
export function log(entry){
  const b = board();
  if (!b || !entry) return;
  const row = {
    id: uid(), who: state.me, verb: entry.verb,
    subject: entry.subject || '', detail: entry.detail || null, at: Date.now()
  };
  b.activity.unshift(row);
  b.activity = b.activity.slice(0, 40);
  activityWriter?.(b.id, row);
}

/* ------------------------------------------------------------
   8. COMMIT
   The universal mutation epilogue: log, repaint, then push.
   ------------------------------------------------------------ */
export function commit(activity, remote){
  if (activity) log(activity);
  repaintFn();
  if (!remote) return Promise.resolve();
  return Promise.resolve().then(remote).catch(onSyncError);
}

function onSyncError(err){
  console.error('[flowlane] could not save that change', err);
  const msg = err?.code === '42501' || /row-level security/i.test(err?.message || '')
    ? 'You do not have permission to change this board'
    : 'Could not save that change — reloading the board';
  toast(msg);
  return resyncFn();
}

/* ------------------------------------------------------------
   9. UNDO
   Snapshot-and-restore is meaningless against a relational backend,
   so every mutation records the inverse operation instead.
   ------------------------------------------------------------ */
const undoStack = [];
export function pushUndo(inverse){
  undoStack.push(inverse);
  if (undoStack.length > 30) undoStack.shift();
}
export const dropUndo = () => undoStack.pop();
export const canUndo  = () => undoStack.length > 0;

export async function undo(){
  const fn = undoStack.pop();
  if (!fn) return toast('Nothing left to undo');
  try {
    await fn();
    repaintFn();
    toast('Change undone');
  } catch(err){
    console.error('[flowlane] undo failed', err);
    toast('Could not undo that change');
    await resyncFn();
  }
}
