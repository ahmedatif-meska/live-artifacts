/* ============================================================
   REALTIME
   One channel scoped to the active board, plus a small channel that
   watches for boards being shared with you.

   Two rules make this safe:
   1. Every merge is keyed strictly on row id, so our own echo is a
      no-op rather than a duplicate card.
   2. Nothing repaints while a drag or an inline rename is in flight —
      renderBoard() replaces innerHTML and would destroy both.
   ============================================================ */
import { supabase } from './supabaseClient.js';
import * as api from './api.js';
import { state, board, safeRepaint, resort } from './store.js';

let boardChannel = null;
let inboxChannel = null;
let reloadBoard = async () => {};
let reloadWorkspace = async () => {};

export function setReloaders({ boardReloader, workspaceReloader }){
  reloadBoard = boardReloader;
  reloadWorkspace = workspaceReloader;
}

/* ------------------------------------------------------------
   MERGING
   ------------------------------------------------------------ */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Replaces or appends by id; never blind-pushes, so an insert echo is idempotent. */
function upsertById(list, item){
  const i = list.findIndex(x => x.id === item.id);
  if (i > -1){
    if (same(list[i], item)) return false;
    list[i] = item;
    return true;
  }
  list.push(item);
  return true;
}
function removeById(list, id){
  const i = list.findIndex(x => x.id === id);
  if (i < 0) return { changed:false, list };
  list.splice(i, 1);
  return { changed:true, list };
}

function applyTask(payload, b){
  if (payload.eventType === 'DELETE') return removeById(b.tasks, payload.old?.id).changed;
  const mapped = api.rowToTask(payload.new);
  const changed = upsertById(b.tasks, mapped);
  if (changed) resort(b);
  return changed;
}
function applyColumn(payload, b){
  if (payload.eventType === 'DELETE'){
    const id = payload.old?.id;
    const hit = removeById(b.columns, id).changed;
    // Postgres cascaded the tasks away; mirror that locally.
    const before = b.tasks.length;
    b.tasks = b.tasks.filter(t => t.colId !== id);
    return hit || b.tasks.length !== before;
  }
  const changed = upsertById(b.columns, api.rowToColumn(payload.new));
  if (changed) resort(b);
  return changed;
}
function applyActivity(payload, b){
  if (payload.eventType === 'DELETE') return removeById(b.activity, payload.old?.id).changed;
  const mapped = api.rowToActivity(payload.new);
  if (b.activity.some(a => a.id === mapped.id)) return false;
  b.activity.unshift(mapped);
  b.activity.sort((x, y) => y.at - x.at);
  b.activity = b.activity.slice(0, 40);
  return true;
}
function applyBoardRow(payload, b){
  if (payload.eventType === 'DELETE'){
    state.boards = state.boards.filter(x => x.id !== b.id);
    state.activeBoardId = state.boards[0]?.id || null;
    return true;
  }
  if (b.name === payload.new.name && b.ownerId === payload.new.owner_id) return false;
  b.name = payload.new.name;
  b.ownerId = payload.new.owner_id;
  return true;
}

/* ------------------------------------------------------------
   SUBSCRIPTION
   ------------------------------------------------------------ */
export function unsubscribeBoard(){
  if (boardChannel){ supabase.removeChannel(boardChannel); boardChannel = null; }
}

export function subscribeBoard(boardId){
  unsubscribeBoard();
  if (!boardId) return;

  const scoped = table => ({ event:'*', schema:'public', table, filter:`board_id=eq.${boardId}` });

  const handle = (kind) => async (payload) => {
    const b = board();
    if (!b || b.id !== boardId) return;
    let changed = false;
    if (kind === 'tasks')          changed = applyTask(payload, b);
    else if (kind === 'columns')   changed = applyColumn(payload, b);
    else if (kind === 'activity')  changed = applyActivity(payload, b);
    else if (kind === 'boards')    changed = applyBoardRow(payload, b);
    else if (kind === 'members'){
      // Membership changes alter who can be assigned work; re-read the board.
      await reloadBoard(boardId);
      changed = true;
    }
    if (changed) safeRepaint();
  };

  boardChannel = supabase.channel(`board:${boardId}`)
    .on('postgres_changes', scoped('tasks'),         handle('tasks'))
    .on('postgres_changes', scoped('board_columns'), handle('columns'))
    .on('postgres_changes', scoped('activity'),      handle('activity'))
    .on('postgres_changes', scoped('board_members'), handle('members'))
    .on('postgres_changes', { event:'*', schema:'public', table:'boards', filter:`id=eq.${boardId}` }, handle('boards'))
    .subscribe(status => {
      // Close the gap between the initial read and the channel going live,
      // and heal anything missed while the socket was down.
      if (status === 'SUBSCRIBED') reloadBoard(boardId).then(safeRepaint);
    });
}

/** Watches for boards being shared with (or unshared from) this user. */
export function subscribeInbox(){
  if (inboxChannel){ supabase.removeChannel(inboxChannel); inboxChannel = null; }
  if (!state.me) return;
  inboxChannel = supabase.channel('my-boards')
    .on('postgres_changes',
        { event:'*', schema:'public', table:'board_members', filter:`user_id=eq.${state.me}` },
        async () => { await reloadWorkspace(); safeRepaint(); })
    .subscribe();
}

export function teardown(){
  unsubscribeBoard();
  if (inboxChannel){ supabase.removeChannel(inboxChannel); inboxChannel = null; }
}
