/* ============================================================
   API
   Every Postgres read and write, plus the mapping between database
   rows (snake_case, relational) and the in-memory model the render
   layer has always used (camelCase, nested).
   ============================================================ */
import { supabase } from './supabaseClient.js';
import { uid } from './util.js';

/* ------------------------------------------------------------
   1. FRACTIONAL ORDERING
   The original app had no order field at all — card order was the
   array index. Fractional positions let a move be a single-row
   UPDATE instead of renumbering a whole column.
   ------------------------------------------------------------ */
export const STEP = 1024;
const MIN_GAP = 1e-6;

export function positionAtEnd(list){
  return list.length ? Math.max(...list.map(x => x.position ?? 0)) + STEP : STEP;
}
export function positionBetween(prev, next){
  if (!prev && !next) return STEP;
  if (!prev) return next.position - STEP;
  if (!next) return prev.position + STEP;
  return (prev.position + next.position) / 2;
}
export const tooTight = (prev, next) => !!(prev && next && Math.abs(next.position - prev.position) < MIN_GAP);

/** Renumbers one column's cards to 1024, 2048, … and persists the new values. */
export async function rebalanceColumn(board, colId){
  const list = board.tasks.filter(t => t.colId === colId);
  list.forEach((t, i) => { t.position = (i + 1) * STEP; });
  await Promise.all(list.map(t =>
    supabase.from('tasks').update({ position: t.position }).eq('id', t.id).then(unwrap)
  ));
}

/* ------------------------------------------------------------
   2. MAPPERS
   ------------------------------------------------------------ */
const ts = v => (v ? Date.parse(v) : Date.now());

export const rowToProfile = r => ({ id:r.id, email:r.email, name:r.display_name, color:r.color, role:r.role });

export const rowToTask = r => ({
  id: r.id,
  colId: r.column_id,
  title: r.title || '',
  desc: r.description || '',
  priority: r.priority || 'medium',
  assignee: r.assignee_id || null,
  due: r.due || '',
  labels: r.labels || [],
  checklist: r.checklist || [],
  comments: r.comments || [],
  attachments: r.attachments || [],
  archived: !!r.archived,
  position: r.position ?? STEP,
  createdAt: ts(r.created_at),
  updatedAt: ts(r.updated_at)
});

export const taskToRow = (t, boardId) => ({
  id: t.id,
  board_id: boardId,
  column_id: t.colId,
  title: t.title,
  description: t.desc,
  priority: t.priority,
  assignee_id: t.assignee || null,
  due: t.due || null,
  labels: t.labels,
  checklist: t.checklist,
  comments: t.comments,
  attachments: t.attachments,
  archived: t.archived,
  position: t.position
});

export const rowToColumn = r => ({
  id: r.id, title: r.title || '', collapsed: !!r.collapsed, position: r.position ?? STEP
});

export const rowToActivity = r => ({
  id: r.id, who: r.actor_id, verb: r.verb, subject: r.subject || '',
  detail: r.detail, at: ts(r.created_at)
});

/** Only the fields the task modal and the context menus can change. */
export function taskPatch(t){
  return {
    column_id: t.colId, title: t.title, description: t.desc, priority: t.priority,
    assignee_id: t.assignee || null, due: t.due || null, labels: t.labels,
    checklist: t.checklist, comments: t.comments, attachments: t.attachments,
    archived: t.archived, position: t.position
  };
}

function unwrap({ data, error }){
  if (error) throw error;
  return data;
}

/* ------------------------------------------------------------
   3. READS
   Six parallel queries, no per-board round trips. RLS scopes every
   one of them to boards the signed-in user may read.
   ------------------------------------------------------------ */
export async function fetchWorkspace(){
  const [boards, cols, tasks, acts, members, profiles] = await Promise.all([
    supabase.from('boards').select('*').order('created_at'),
    supabase.from('board_columns').select('*').order('position'),
    supabase.from('tasks').select('*').order('position'),
    supabase.from('activity').select('*').order('created_at', { ascending:false }).limit(400),
    supabase.from('board_members').select('*'),
    supabase.from('profiles').select('*')
  ]);
  [boards, cols, tasks, acts, members, profiles].forEach(unwrap);

  const byBoard = (rows, key = 'board_id') => {
    const m = new Map();
    for (const r of rows.data) {
      if (!m.has(r[key])) m.set(r[key], []);
      m.get(r[key]).push(r);
    }
    return m;
  };
  const colsBy = byBoard(cols), tasksBy = byBoard(tasks), actsBy = byBoard(acts), memBy = byBoard(members);

  return {
    profiles: profiles.data.map(rowToProfile),
    boards: boards.data.map(b => {
      const mem = memBy.get(b.id) || [];
      return {
        id: b.id,
        name: b.name,
        ownerId: b.owner_id,
        members: mem.map(m => m.user_id),
        memberRoles: Object.fromEntries(mem.map(m => [m.user_id, m.role])),
        columns: (colsBy.get(b.id) || []).map(rowToColumn),
        tasks:   (tasksBy.get(b.id) || []).map(rowToTask),
        activity:(actsBy.get(b.id) || []).map(rowToActivity).slice(0, 40)
      };
    })
  };
}

/** Re-reads a single board — used to heal after a failed write or a realtime gap. */
export async function fetchBoard(boardId){
  const [b, cols, tasks, acts, members] = await Promise.all([
    supabase.from('boards').select('*').eq('id', boardId).maybeSingle(),
    supabase.from('board_columns').select('*').eq('board_id', boardId).order('position'),
    supabase.from('tasks').select('*').eq('board_id', boardId).order('position'),
    supabase.from('activity').select('*').eq('board_id', boardId).order('created_at', { ascending:false }).limit(40),
    supabase.from('board_members').select('*').eq('board_id', boardId)
  ]);
  [b, cols, tasks, acts, members].forEach(unwrap);
  if (!b.data) return null;
  return {
    id: b.data.id,
    name: b.data.name,
    ownerId: b.data.owner_id,
    members: members.data.map(m => m.user_id),
    memberRoles: Object.fromEntries(members.data.map(m => [m.user_id, m.role])),
    columns: cols.data.map(rowToColumn),
    tasks: tasks.data.map(rowToTask),
    activity: acts.data.map(rowToActivity)
  };
}

export const fetchProfiles = () =>
  supabase.from('profiles').select('*').then(unwrap).then(rows => rows.map(rowToProfile));

/* ------------------------------------------------------------
   4. WRITES
   ------------------------------------------------------------ */
export const insertBoard = (b, ownerId) =>
  supabase.from('boards').insert({ id: b.id, name: b.name, owner_id: ownerId }).then(unwrap);

export const updateBoard = (id, patch) =>
  supabase.from('boards').update(patch).eq('id', id).then(unwrap);

export const deleteBoard = id =>
  supabase.from('boards').delete().eq('id', id).then(unwrap);

export const insertColumn = (c, boardId) =>
  supabase.from('board_columns')
    .insert({ id:c.id, board_id:boardId, title:c.title, collapsed:c.collapsed, position:c.position })
    .then(unwrap);

export const updateColumn = (id, patch) =>
  supabase.from('board_columns').update(patch).eq('id', id).then(unwrap);

export const deleteColumn = id =>
  supabase.from('board_columns').delete().eq('id', id).then(unwrap);   // tasks cascade

export const insertTask = (t, boardId) =>
  supabase.from('tasks').insert(taskToRow(t, boardId)).then(unwrap);

export const updateTask = (id, patch) =>
  supabase.from('tasks').update(patch).eq('id', id).then(unwrap);

export const deleteTask = id =>
  supabase.from('tasks').delete().eq('id', id).then(unwrap);

export const insertActivity = (boardId, a) =>
  supabase.from('activity')
    .insert({ id:a.id, board_id:boardId, actor_id:a.who, verb:a.verb, subject:a.subject, detail:a.detail })
    .then(unwrap);

export const updateProfile = (id, patch) =>
  supabase.from('profiles').update(patch).eq('id', id).then(unwrap);

/* ------------------------------------------------------------
   5. FIRST RUN
   ------------------------------------------------------------ */
const DEFAULT_COLUMNS = ['To Do', 'In Progress', 'Done'];

/** A brand-new account gets one empty board — the same three columns the app always started with. */
export async function createDefaultBoard(ownerId, name = 'Product Launch'){
  const b = { id: uid(), name, ownerId, members:[ownerId], memberRoles:{ [ownerId]:'owner' },
              columns:[], tasks:[], activity:[] };
  await insertBoard(b, ownerId);
  b.columns = DEFAULT_COLUMNS.map((title, i) => ({ id: uid(), title, collapsed:false, position:(i+1)*STEP }));
  await supabase.from('board_columns').insert(
    b.columns.map(c => ({ id:c.id, board_id:b.id, title:c.title, collapsed:false, position:c.position }))
  ).then(unwrap);
  return b;
}

/* ------------------------------------------------------------
   6. LEGACY IMPORT
   The pre-Supabase app kept everything in one localStorage blob.
   ------------------------------------------------------------ */
export const LEGACY_KEY = 'flowlane:v1';
export const LEGACY_DONE_KEY = 'flowlane:v1:imported';

export function readLegacy(){
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.boards) || !parsed.boards.length) return null;
    return parsed;
  } catch(e){ return null; }
}
export function retireLegacy(){
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw){ localStorage.setItem(LEGACY_DONE_KEY, raw); localStorage.removeItem(LEGACY_KEY); }
  } catch(e){}
}

/**
 * Rebuilds the old localStorage blob as real rows. Old text ids are remapped to
 * uuids and old fake assignees (u1–u5) are dropped, since they have no real profile.
 */
export async function importLegacy(legacy, ownerId){
  const created = [];
  for (const old of legacy.boards){
    const idMap = new Map();
    const boardId = uid();
    const b = { id: boardId, name: old.name || 'Imported board', ownerId,
                members:[ownerId], memberRoles:{ [ownerId]:'owner' },
                columns:[], tasks:[], activity:[] };
    await insertBoard(b, ownerId);

    b.columns = (old.columns || []).map((c, i) => {
      const id = uid();
      idMap.set(c.id, id);
      return { id, title: c.title || 'Column', collapsed: !!c.collapsed, position: (i+1)*STEP };
    });
    if (b.columns.length){
      await supabase.from('board_columns').insert(
        b.columns.map(c => ({ id:c.id, board_id:boardId, title:c.title, collapsed:c.collapsed, position:c.position }))
      ).then(unwrap);
    }

    const perCol = new Map();
    b.tasks = (old.tasks || [])
      .filter(t => idMap.has(t.colId))
      .map(t => {
        const colId = idMap.get(t.colId);
        const n = (perCol.get(colId) || 0) + 1;
        perCol.set(colId, n);
        return {
          id: uid(), colId,
          title: t.title || '', desc: t.desc || '', priority: t.priority || 'medium',
          assignee: null, due: t.due || '',
          labels: Array.isArray(t.labels) ? t.labels : [],
          checklist: (t.checklist || []).map(k => ({ id: uid(), text: k.text || '', done: !!k.done })),
          comments: [], attachments: (t.attachments || []).map(a => ({ id: uid(), name: a.name || 'file', size: a.size || 0 })),
          archived: !!t.archived, position: n * STEP,
          createdAt: t.createdAt || Date.now(), updatedAt: t.updatedAt || Date.now()
        };
      });
    if (b.tasks.length){
      await supabase.from('tasks').insert(b.tasks.map(t => taskToRow(t, boardId))).then(unwrap);
    }
    created.push(b);
  }
  return created;
}
