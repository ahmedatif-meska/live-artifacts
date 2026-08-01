/* ============================================================
   ACTIONS
   Every board mutation. Each one writes to local state first (so the
   UI is instant), pushes the matching row to Postgres, and records an
   inverse operation so Ctrl+Z can reverse both.
   ============================================================ */
import { uid, esc, clone, toast } from './util.js';
import {
  state, ui, board, task, column,
  commit, pushUndo, undo, resync, savePrefs, resort, boardSwitched, canWrite
} from './store.js';
import * as api from './api.js';

/* ------------------------------------------------------------
   HELPERS
   ------------------------------------------------------------ */
const colTasks = (b, colId) => b.tasks.filter(t => t.colId === colId && !t.archived);

/** Refuses a write early rather than letting RLS reject it after an optimistic paint. */
function guard(){
  if (canWrite()) return true;
  toast('You have view-only access to this board');
  return false;
}

/* ------------------------------------------------------------
   TASKS
   ------------------------------------------------------------ */
export function createTask(draft){
  const b = board();
  if (!b || !guard()) return;
  draft.position = api.positionAtEnd(colTasks(b, draft.colId));
  b.tasks.push(draft);
  resort(b);

  pushUndo(async () => {
    b.tasks = b.tasks.filter(t => t.id !== draft.id);
    await api.deleteTask(draft.id);
  });
  commit({ verb:'created', subject: draft.title }, () => api.insertTask(draft, b.id));
  toast('Task created');
}

/** Saves the modal draft over the stored task, sending only the fields that changed. */
export function updateTaskFromDraft(draft, original){
  const b = board();
  if (!b || !guard()) return;
  const i = b.tasks.findIndex(t => t.id === draft.id);
  if (i < 0) return;

  const before = clone(b.tasks[i]);
  const movedTo = before.colId !== draft.colId ? column(draft.colId) : null;
  if (movedTo) draft.position = api.positionAtEnd(colTasks(b, draft.colId));
  else draft.position = before.position;
  draft.createdAt = before.createdAt;
  draft.updatedAt = Date.now();
  b.tasks[i] = draft;
  resort(b);

  // Only changed columns go over the wire, so two people editing different
  // fields of the same task merge instead of clobbering each other.
  const full = api.taskPatch(draft);
  const prior = api.taskPatch(before);
  const patch = {};
  for (const k of Object.keys(full)){
    if (JSON.stringify(full[k]) !== JSON.stringify(prior[k])) patch[k] = full[k];
  }

  pushUndo(async () => {
    const j = b.tasks.findIndex(t => t.id === before.id);
    if (j > -1) b.tasks[j] = before;
    resort(b);
    await api.updateTask(before.id, api.taskPatch(before));
  });

  const activity = movedTo
    ? { verb:'moved',  subject: draft.title, detail: movedTo.title }
    : { verb:'edited', subject: draft.title };
  commit(activity, Object.keys(patch).length ? () => api.updateTask(draft.id, patch) : null);
  toast('Changes saved');
}

export function deleteTask(id){
  const b = board(), t = task(id);
  if (!b || !t || !guard()) return;
  const snapshot = clone(t);
  b.tasks = b.tasks.filter(x => x.id !== id);

  pushUndo(async () => {
    b.tasks.push(snapshot);
    resort(b);
    await api.insertTask(snapshot, b.id);
  });
  commit({ verb:'deleted', subject: t.title }, () => api.deleteTask(id));
  toast('Deleted &ldquo;' + esc(t.title) + '&rdquo;', 'Undo', undo);
}

export function duplicateTask(id){
  const b = board(), t = task(id);
  if (!b || !t || !guard()) return;
  const copy = clone(t);
  copy.id = uid();
  copy.title = t.title + ' (copy)';
  copy.createdAt = copy.updatedAt = Date.now();
  copy.checklist.forEach(k => k.id = uid());
  copy.comments.forEach(c => c.id = uid());
  copy.attachments.forEach(a => a.id = uid());

  // Slot it directly after the original rather than at the end of the column.
  const list = colTasks(b, t.colId);
  const at = list.indexOf(t);
  copy.position = api.positionBetween(t, list[at + 1] || null);
  if (api.tooTight(t, list[at + 1])) copy.position = api.positionAtEnd(list);
  b.tasks.push(copy);
  resort(b);

  pushUndo(async () => {
    b.tasks = b.tasks.filter(x => x.id !== copy.id);
    await api.deleteTask(copy.id);
  });
  commit({ verb:'duplicated', subject: t.title }, () => api.insertTask(copy, b.id));
  toast('Task duplicated');
}

export function archiveTask(id, on = true){
  const t = task(id);
  if (!t || !guard()) return;
  const was = t.archived;
  t.archived = on;
  t.updatedAt = Date.now();

  pushUndo(async () => {
    t.archived = was;
    await api.updateTask(id, { archived: was });
  });
  commit({ verb: on ? 'archived' : 'restored', subject: t.title },
         () => api.updateTask(id, { archived: on }));
  toast(on ? 'Task archived' : 'Task restored', 'Undo', undo);
}

const FIELD_COLUMN = { priority:'priority', assignee:'assignee_id', title:'title', desc:'description', due:'due' };

export function setField(id, key, value, label){
  const t = task(id);
  if (!t || !guard()) return;
  const was = t[key];
  if (was === value) return;
  t[key] = value;
  t.updatedAt = Date.now();

  const col = FIELD_COLUMN[key] || key;
  pushUndo(async () => {
    t[key] = was;
    await api.updateTask(id, { [col]: was ?? null });
  });
  commit({ verb:'changed ' + label + ' on', subject: t.title },
         () => api.updateTask(id, { [col]: value ?? null }));
}

export function renameTask(id, title){
  const t = task(id);
  if (!t || !guard()) return;
  const was = t.title;
  if (!title || title === was) return;
  t.title = title;
  t.updatedAt = Date.now();

  pushUndo(async () => { t.title = was; await api.updateTask(id, { title: was }); });
  commit({ verb:'renamed a task to', subject: title }, () => api.updateTask(id, { title }));
}

/**
 * Moves a card. Callers pass the ids of the cards it landed between rather
 * than an index: the rendered list is filtered and sorted, so an index into
 * it does not address the same slot in the underlying data.
 */
export function moveTask(id, toColId, { prevId = null, nextId = null } = {}){
  const b = board(), t = task(id), to = column(toColId);
  if (!b || !t || !to || !guard()) return;
  const from = column(t.colId);
  const sameColumn = t.colId === toColId;

  // Under a non-manual sort the on-screen order has no relation to manual
  // order, so honouring the drop would persist a position nobody chose.
  if (ui.sort !== 'manual'){
    if (sameColumn){
      toast('Sorting is on — switch to Manual order to reorder cards');
      return;
    }
    prevId = null; nextId = null;   // cross-column is still meaningful: append
  }

  const before = { colId: t.colId, position: t.position };
  const siblings = colTasks(b, toColId).filter(x => x.id !== id);
  let prev = prevId ? siblings.find(x => x.id === prevId) : null;
  let next = nextId ? siblings.find(x => x.id === nextId) : null;
  if (!prev && !next && !prevId && !nextId) prev = siblings[siblings.length - 1] || null;

  const tight = api.tooTight(prev, next);
  t.colId = toColId;
  t.position = tight ? (prev ? prev.position : api.STEP) : api.positionBetween(prev, next);
  t.updatedAt = Date.now();
  resort(b);

  pushUndo(async () => {
    t.colId = before.colId;
    t.position = before.position;
    resort(b);
    await api.updateTask(id, { column_id: before.colId, position: before.position });
  });

  const activity = (from && from.id !== to.id) ? { verb:'moved', subject:t.title, detail:to.title } : null;
  commit(activity, async () => {
    await api.updateTask(id, { column_id: toColId, position: t.position });
    // Fractional gaps only run out after ~50 subdivisions in the same spot.
    if (tight){ await api.rebalanceColumn(b, toColId); resort(b); }
  });
}

/* ------------------------------------------------------------
   COLUMNS
   ------------------------------------------------------------ */
export function addColumn(){
  const b = board();
  if (!b || !guard()) return null;
  const c = { id: uid(), title:'New column', collapsed:false, position: api.positionAtEnd(b.columns) };
  b.columns.push(c);
  resort(b);

  pushUndo(async () => {
    b.columns = b.columns.filter(x => x.id !== c.id);
    await api.deleteColumn(c.id);
  });
  commit({ verb:'added the column', subject:'New column' }, () => api.insertColumn(c, b.id));
  return c;
}

export function deleteColumn(id){
  const b = board(), c = column(id);
  if (!b || !c || !guard()) return;
  const colSnapshot = clone(c);
  const removed = b.tasks.filter(t => t.colId === id).map(clone);
  b.columns = b.columns.filter(x => x.id !== id);
  b.tasks = b.tasks.filter(t => t.colId !== id);

  pushUndo(async () => {
    b.columns.push(colSnapshot);
    removed.forEach(t => b.tasks.push(t));
    resort(b);
    await api.insertColumn(colSnapshot, b.id);
    if (removed.length) await Promise.all(removed.map(t => api.insertTask(t, b.id)));
  });
  // Tasks go with it via ON DELETE CASCADE — one round trip, not N.
  commit({ verb:'deleted the column', subject: c.title }, () => api.deleteColumn(id));
  toast('Column &ldquo;'+esc(c.title)+'&rdquo; deleted with ' + removed.length + ' task' + (removed.length===1?'':'s'), 'Undo', undo);
}

export function renameColumn(id, title){
  const c = column(id);
  if (!c || !guard()) return;
  const was = c.title;
  if (!title || title === was) return;
  c.title = title;

  pushUndo(async () => { c.title = was; await api.updateColumn(id, { title: was }); });
  commit({ verb:'renamed a column to', subject: title }, () => api.updateColumn(id, { title }));
}

export function setColumnCollapsed(id, collapsed){
  const c = column(id);
  if (!c || !guard()) return;
  const was = c.collapsed;
  c.collapsed = collapsed;
  pushUndo(async () => { c.collapsed = was; await api.updateColumn(id, { collapsed: was }); });
  commit(null, () => api.updateColumn(id, { collapsed }));
}

/** Repositions one column between its new neighbours — a single-row update. */
function placeColumn(b, c, index){
  const others = b.columns.filter(x => x.id !== c.id);
  const prev = others[index - 1] || null;
  const next = others[index] || null;
  c.position = api.positionBetween(prev, next);
  resort(b);
}

export function moveColumn(id, dir){
  const b = board(), c = column(id);
  if (!b || !c || !guard()) return;
  const i = b.columns.indexOf(c), j = i + dir;
  if (j < 0 || j >= b.columns.length) return;

  const was = c.position;
  placeColumn(b, c, j);
  pushUndo(async () => { c.position = was; resort(b); await api.updateColumn(id, { position: was }); });
  commit(null, () => api.updateColumn(id, { position: c.position }));
}

/**
 * Called after a column drag; `order` is the ids in their new on-screen order.
 * Renumbers straight from that order rather than trying to deduce which column
 * moved — "first index that differs" picks the wrong column whenever something
 * is dragged leftwards. Boards have a handful of columns, so writing each
 * changed one is cheaper than getting this subtly wrong.
 */
export function reorderColumns(order){
  const b = board();
  if (!b || !guard()) return;
  const before = b.columns.map(c => ({ id:c.id, position:c.position }));
  const changed = [];
  order.forEach((id, i) => {
    const c = b.columns.find(x => x.id === id);
    if (!c) return;
    const pos = (i + 1) * api.STEP;
    if (c.position !== pos){ c.position = pos; changed.push(c); }
  });
  if (!changed.length) return;
  resort(b);

  pushUndo(async () => {
    before.forEach(s => { const c = b.columns.find(x => x.id === s.id); if (c) c.position = s.position; });
    resort(b);
    await Promise.all(before.map(s => api.updateColumn(s.id, { position: s.position })));
  });
  commit(null, () => Promise.all(changed.map(c => api.updateColumn(c.id, { position: c.position }))));
}

/* ------------------------------------------------------------
   BOARDS
   ------------------------------------------------------------ */
export function switchBoard(id){
  if (!state.boards.some(b => b.id === id)) return;
  state.activeBoardId = id;
  savePrefs();
  commit();
  boardSwitched();
}

export async function newBoard(){
  try {
    const b = await api.createDefaultBoard(state.me, 'Untitled board');
    state.boards.push(b);
    state.activeBoardId = b.id;
    savePrefs();
    pushUndo(async () => {
      state.boards = state.boards.filter(x => x.id !== b.id);
      state.activeBoardId = state.boards[0]?.id || null;
      savePrefs();
      await api.deleteBoard(b.id);
      boardSwitched();
    });
    commit();
    boardSwitched();
    return b;
  } catch(err){
    console.error('[flowlane] could not create board', err);
    toast('Could not create that board');
    return null;
  }
}

export function renameBoard(name){
  const b = board();
  if (!b || !name) return;
  if (b.ownerId !== state.me && !state.isAdmin && !canWrite()) return;
  const was = b.name;
  if (name === was) return;
  b.name = name;

  pushUndo(async () => { b.name = was; await api.updateBoard(b.id, { name: was }); });
  commit({ verb:'renamed the board to', subject: name }, () => api.updateBoard(b.id, { name }));
}

export function deleteBoard(){
  const b = board();
  if (!b) return;
  if (state.boards.length < 2){
    toast('This is your only board. Create another one before deleting it.');
    return;
  }
  if (b.ownerId !== state.me && !state.isAdmin){
    toast('Only the board owner can delete this board');
    return;
  }
  const snapshot = clone(b);
  const i = state.boards.indexOf(b);
  state.boards.splice(i, 1);
  state.activeBoardId = state.boards[Math.max(0, i-1)].id;
  savePrefs();

  pushUndo(async () => {
    // The row and everything under it were cascaded away, so rebuild it.
    await api.insertBoard(snapshot, snapshot.ownerId);
    await Promise.all(snapshot.columns.map(c => api.insertColumn(c, snapshot.id)));
    await Promise.all(snapshot.tasks.map(t => api.insertTask(t, snapshot.id)));
    state.boards.splice(i, 0, snapshot);
    state.activeBoardId = snapshot.id;
    savePrefs();
    boardSwitched();
  });
  commit({ verb:'deleted the board', subject: b.name }, () => api.deleteBoard(b.id));
  boardSwitched();
  toast('Board &ldquo;' + esc(b.name) + '&rdquo; deleted', 'Undo', undo, 9000);
}
