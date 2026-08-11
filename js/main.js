/* ============================================================
   MAIN
   Boot sequence and every event binding. Loaded as a module, so
   nothing leaks onto window — the original file had no inline
   onclick attributes, so nothing depended on globals.
   ============================================================ */
import { supabase } from './supabaseClient.js';
import { $, $$, esc, toast } from './util.js';
import { PRIORITIES } from './constants.js';
import {
  state, ui, board, task, column, member, boardMembers,
  loadPrefs, savePrefs, resort, undo, commit,
  setRepaint, setResync, setActivityWriter, setBoardSwitched,
  safeRepaint, flushRepaint
} from './store.js';
import * as api from './api.js';
import { initAuthUI, openGate, closeGate, resetGate, signOut, adoptSession, isGateOpen } from './auth.js';
import { initChatWidget, showChatWidget, hideChatWidget } from './chatWidget.js';
import {
  renderAll, renderChrome, renderBoard, applyTheme,
  openMenu, closeMenu, openOverlay, closeOverlays
} from './render.js';
import { openTaskModal, openArchive, initModals, isTaskModalOpen } from './modals.js';
import { initDragDrop, cleanupDrag } from './dragdrop.js';
import { subscribeBoard, subscribeInbox, unsubscribeBoard, teardown, setReloaders } from './realtime.js';
import {
  createTask, deleteTask, duplicateTask, archiveTask, setField, moveTask, renameTask,
  addColumn, deleteColumn, moveColumn, renameColumn, setColumnCollapsed,
  switchBoard, newBoard, renameBoard, deleteBoard
} from './actions.js';

const boardEl = $('#board');

/* ============================================================
   1. DATA LOADING
   ============================================================ */
async function loadWorkspace(){
  const { boards, profiles } = await api.fetchWorkspace();
  state.profiles = new Map(profiles.map(p => [p.id, p]));
  state.isAdmin = state.profiles.get(state.me)?.role === 'admin';
  state.boards = boards;
  boards.forEach(resort);
  if (!state.boards.some(b => b.id === state.activeBoardId)) {
    state.activeBoardId = state.boards[0]?.id || null;
  }
  savePrefs();
}

/** Re-reads one board from the server — the cure for a failed write or a missed event. */
async function reloadBoard(boardId = state.activeBoardId){
  if (!boardId) return;
  try {
    const fresh = await api.fetchBoard(boardId);
    const i = state.boards.findIndex(b => b.id === boardId);
    if (!fresh){                              // it was deleted out from under us
      if (i > -1) state.boards.splice(i, 1);
      state.activeBoardId = state.boards[0]?.id || null;
      savePrefs();
      subscribeBoard(state.activeBoardId);
      return;
    }
    resort(fresh);
    if (i > -1) state.boards[i] = fresh; else state.boards.push(fresh);
    // A new collaborator may have appeared alongside the change.
    const profiles = await api.fetchProfiles();
    state.profiles = new Map(profiles.map(p => [p.id, p]));
  } catch(err){
    console.error('[flowlane] could not reload the board', err);
  }
}

async function firstRun(){
  if (state.boards.length) return;
  const b = await api.createDefaultBoard(state.me);
  state.boards.push(b);
  state.activeBoardId = b.id;
  savePrefs();
}

/** The pre-Supabase app kept everything in one localStorage blob. Offer to bring it over. */
function offerLegacyImport(){
  const legacy = api.readLegacy();
  if (!legacy) return;
  const n = legacy.boards.reduce((s, b) => s + (b.tasks?.length || 0), 0);
  toast(
    `Found a board saved on this device with ${n} task${n === 1 ? '' : 's'}. Import it into your account?`,
    'Import',
    async () => {
      try {
        const created = await api.importLegacy(legacy, state.me);
        created.forEach(b => { resort(b); state.boards.push(b); });
        if (created.length){
          state.activeBoardId = created[0].id;
          savePrefs();
          subscribeBoard(state.activeBoardId);
        }
        api.retireLegacy();
        renderAll();
        toast(`Imported ${created.length} board${created.length === 1 ? '' : 's'}`);
      } catch(err){
        console.error('[flowlane] import failed', err);
        toast('Could not import that board — your local copy is untouched');
      }
    },
    20000
  );
}

/* ============================================================
   2. SESSION LIFECYCLE
   ============================================================ */
let booted = false;

async function enterApp(session){
  adoptSession(session);
  closeGate();
  try {
    await loadWorkspace();
    await firstRun();
  } catch(err){
    console.error('[flowlane] could not load your workspace', err);
    toast('Could not load your boards. Check your connection and refresh.');
  }
  applyTheme();
  renderAll();
  subscribeBoard(state.activeBoardId);
  subscribeInbox();
  showChatWidget();
  if (!booted){ booted = true; offerLegacyImport(); }
}

function leaveApp(){
  teardown();
  state.me = null;
  state.email = null;
  state.isAdmin = false;
  state.boards = [];
  state.profiles = new Map();
  state.activeBoardId = null;
  booted = false;
  renderAll();
  resetGate();
  openGate();
  hideChatWidget();
}

/* ============================================================
   3. NAVIGATION AND CHROME
   ============================================================ */
function go(page){
  ui.page = page;
  renderChrome();
  $('#sidebar').classList.remove('open');
  $('#scrim').classList.remove('open');
}

$$('.nav-item[data-page]').forEach(n => n.onclick = () => go(n.dataset.page));

$('#btnGoBoard').onclick = e => {
  // one board: go straight there. More than one: pick which board to open.
  if (state.boards.length < 2) return go('board');
  const r = e.currentTarget.getBoundingClientRect();
  openMenu(r.right - 250, r.bottom + 8, [
    { header:'Open board' },
    ...state.boards.map(bd => {
      const n = bd.tasks.filter(t => !t.archived).length;
      return {
        label: bd.name + ' · ' + n + (n === 1 ? ' task' : ' tasks'),
        icon:'i-board',
        check: bd.id === state.activeBoardId,
        onClick: () => { switchBoard(bd.id); go('board'); }
      };
    })
  ]);
};

$('#btnMenu').onclick = () => { $('#sidebar').classList.toggle('open'); $('#scrim').classList.toggle('open'); };
$('#scrim').onclick = () => { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('open'); };
$('#btnNewTask').onclick = () => openTaskModal(null, null);
$('#btnNewTaskTop').onclick = () => { go('board'); openTaskModal(null, null); };
$('#btnArchive').onclick = openArchive;
$('#btnTheme').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; applyTheme(); renderChrome(); savePrefs(); };

/* account menu — replaces the old "work as one of five fake people" switcher */
$('#btnWhoami').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  const me = member(state.me);
  const items = [
    { header: 'Signed in as ' + (state.email || 'unknown') },
    ...(state.isAdmin ? [{ note: 'Admin — you can see and edit every board.' }] : []),
    { label: 'Change display name…', icon:'i-pencil', onClick: changeDisplayName },
    { sep: true },
    { label: 'Sign out', icon:'i-undo', danger: true, onClick: () => signOut() }
  ];
  openMenu(r.left, Math.max(12, r.top - 8 - items.length * 38), items);
};

async function changeDisplayName(){
  const me = member(state.me);
  const next = prompt('Your display name', me?.name || '');
  if (next === null) return;
  const name = next.trim();
  if (!name || name === me?.name) return;
  const was = me.name;
  me.name = name;
  renderAll();
  try { await api.updateProfile(state.me, { display_name: name }); }
  catch(err){
    me.name = was;
    renderAll();
    console.error(err);
    toast('Could not change your display name');
  }
}

/* filters */
$('#search').addEventListener('input', e => { ui.search = e.target.value; renderBoard(); renderChrome(); });
[['#fPriority','priority'],['#fAssignee','assignee'],['#fLabel','label'],['#fDue','due'],['#fStatus','status'],['#fSort','sort']]
  .forEach(([sel,key]) => $(sel).addEventListener('change', e => { ui[key] = e.target.value; renderBoard(); renderChrome(); }));
$('#btnClearFilters').onclick = () => {
  Object.assign(ui, { search:'', priority:'', assignee:'', label:'', due:'', status:'' });
  $('#search').value = '';
  renderBoard(); renderChrome();
};

/* ============================================================
   4. BOARDS
   ============================================================ */
function renameBoardInline(){
  go('board');
  const t = $('#boardTitle');
  t.focus(); document.getSelection().selectAllChildren(t);
  t.scrollIntoView({ behavior:'smooth', block:'center' });
}

$('#btnBoardMenu').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  const b = board();
  if (!b) return;
  const n = b.tasks.length;
  const short = b.name.length > 22 ? b.name.slice(0,22) + '…' : b.name;
  openMenu(r.right - 190, r.bottom + 8, [
    { label:'Delete board…', icon:'i-trash', danger:true, onClick: () => {
        if (state.boards.length < 2) return deleteBoard();
        openMenu(r.right - 250, r.bottom + 8, [
          { note:'Delete “'+short+'” and its '+n+' task'+(n===1?'':'s')+'? You can undo this straight after.' },
          { label:'Yes, delete this board', icon:'i-trash', danger:true, onClick: deleteBoard },
          { label:'Keep the board', icon:'i-x' }
        ]);
      } }
  ]);
};

$('#boardSwitcher').onchange = async e => {
  if (e.target.value === '__new'){ await newBoard(); go('board'); renameBoardInline(); return; }
  switchBoard(e.target.value);
};

/* board name inline edit */
const btitle = $('#boardTitle');
btitle.addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); btitle.blur(); } });
btitle.addEventListener('blur', () => {
  const b = board();
  if (!b) return;
  const v = btitle.textContent.trim();
  if (!v){ btitle.textContent = b.name; return; }
  renameBoard(v);
});

/* ============================================================
   5. BOARD DELEGATION
   #board is rebuilt wholesale on every render, so everything is
   delegated from the stable container.
   ============================================================ */
let openTimer = null;

boardEl.addEventListener('click', e => {
  const col = e.target.closest('.column');
  if (e.target.closest('#btnAddColumn')){
    const c = addColumn();
    if (c){
      const el = $('.column[data-id="'+c.id+'"] [data-col-title]');
      if (el){ el.focus(); document.getSelection().selectAllChildren(el); el.scrollIntoView({behavior:'smooth',inline:'center'}); }
    }
    return;
  }
  if (e.target.closest('[data-col-add]')) return openTaskModal(null, col.dataset.id);
  if (e.target.closest('[data-col-expand]')) return setColumnCollapsed(col.dataset.id, false);
  if (e.target.closest('[data-col-menu]')){
    const r = e.target.closest('[data-col-menu]').getBoundingClientRect();
    const c = column(col.dataset.id);
    return openMenu(r.left - 150, r.bottom + 6, [
      { label:'Rename column', icon:'i-pencil', onClick: () => {
          const el = col.querySelector('[data-col-title]'); el.focus(); document.getSelection().selectAllChildren(el); } },
      { label:'Add task', icon:'i-plus', onClick: () => openTaskModal(null, c.id) },
      { label:c.collapsed ? 'Expand column' : 'Collapse column', icon:c.collapsed ? 'i-chev-r' : 'i-chev-l',
        onClick: () => setColumnCollapsed(c.id, !c.collapsed) },
      { sep:true },
      { label:'Move left',  icon:'i-chev-l', onClick: () => moveColumn(c.id, -1) },
      { label:'Move right', icon:'i-chev-r', onClick: () => moveColumn(c.id, 1) },
      { sep:true },
      { label:'Delete column', icon:'i-trash', danger:true, onClick: () => deleteColumn(c.id) }
    ]);
  }
  const card = e.target.closest('.task');
  if (!card || e.target.closest('[contenteditable="true"]')) return;
  // a click on the title waits a beat: a second click means "rename" instead of "open"
  if (e.target.closest('[data-title]')){
    clearTimeout(openTimer);
    openTimer = setTimeout(() => openTaskModal(card.dataset.id), 200);
  } else openTaskModal(card.dataset.id);
});

boardEl.addEventListener('contextmenu', e => {
  const card = e.target.closest('.task');
  if (!card) return;
  e.preventDefault();
  const id = card.dataset.id, t = task(id);
  if (!t) return;
  openMenu(e.clientX, e.clientY, [
    { label:'Open details', icon:'i-board', onClick: () => openTaskModal(id) },
    { label:'Rename', icon:'i-pencil', onClick: () => startInlineTitle(card) },
    { label:'Duplicate', icon:'i-copy', onClick: () => duplicateTask(id) },
    { sep:true },
    { header:'Priority' },
    ...Object.entries(PRIORITIES).map(([k,v]) => ({ label:v, icon:'i-flag', check:t.priority===k, onClick: () => setField(id,'priority',k,'priority') })),
    { sep:true },
    { header:'Assignee' },
    ...boardMembers().map(m => ({ label:m.name, icon:'i-user', check:t.assignee===m.id, onClick: () => setField(id,'assignee',m.id,'the assignee') })),
    { label:'Unassigned', icon:'i-user', check:!t.assignee, onClick: () => setField(id,'assignee',null,'the assignee') },
    { sep:true },
    { header:'Move to' },
    ...board().columns.filter(c => c.id !== t.colId).map(c => ({ label:c.title, icon:'i-board', onClick: () => moveTask(id, c.id) })),
    { sep:true },
    { label:'Archive', icon:'i-archive', onClick: () => archiveTask(id) },
    { label:'Delete task', icon:'i-trash', danger:true, onClick: () => deleteTask(id) }
  ]);
});

function startInlineTitle(card){
  const h = card.querySelector('[data-title]');
  card.draggable = false;
  h.setAttribute('contenteditable','true');
  h.focus();
  document.getSelection().selectAllChildren(h);
}
boardEl.addEventListener('dblclick', e => {
  const h = e.target.closest('[data-title]');
  if (!h) return;
  clearTimeout(openTimer);
  startInlineTitle(h.closest('.task'));
});
boardEl.addEventListener('keydown', e => {
  const h = e.target.closest('[data-title], [data-col-title]');
  if (!h) return;
  if (e.key === 'Enter'){ e.preventDefault(); h.blur(); }
  if (e.key === 'Escape'){ e.preventDefault(); renderBoard(); }
}, true);
boardEl.addEventListener('blur', e => {
  const h = e.target;
  if (h.matches?.('[data-title]')){
    const card = h.closest('.task'), t = task(card.dataset.id);
    const v = h.textContent.trim();
    h.setAttribute('contenteditable','false'); card.draggable = true;
    if (v && t && v !== t.title) renameTask(t.id, v);
    else h.textContent = t ? t.title : v;
  }
  if (h.matches?.('[data-col-title]')){
    const c = column(h.closest('.column').dataset.id);
    const v = h.textContent.trim();
    if (v && c && v !== c.title) renameColumn(c.id, v);
    else if (c) h.textContent = c.title;
  }
  flushRepaint();     // a remote update may have been waiting for this edit to end
}, true);

document.addEventListener('focusout', () => setTimeout(flushRepaint, 0));

/* ============================================================
   6. KEYBOARD SHORTCUTS
   ============================================================ */
addEventListener('keydown', e => {
  // Nothing behind the sign-in gate should respond to keys.
  if (isGateOpen()){
    if (e.key === 'Escape') e.preventDefault();
    return;
  }
  const typing = e.target.matches('input, textarea, select, [contenteditable="true"]');
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && isTaskModalOpen()){
    e.preventDefault();
    $('#btnSaveTask').click();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing){ e.preventDefault(); return undo(); }
  if (e.key === 'Escape'){ closeMenu(); closeOverlays(); if (typing) e.target.blur(); return; }
  if (typing) return;
  if (e.key === '/'){ e.preventDefault(); $('#search').focus(); return; }
  if (e.key === '?'){ openOverlay('#kbdOverlay'); return; }
  const k = e.key.toLowerCase();
  if (k === 'n'){ e.preventDefault(); go('board'); openTaskModal(null, null); }
  if (k === 'c' && ui.page === 'board') addColumn();
  if (k === 'd') $('#btnTheme').click();
  if (e.key === '1') go('home');
  if (e.key === '2') go('board');
});

/* ============================================================
   7. INIT
   ============================================================ */
setRepaint(renderAll);
setResync(() => reloadBoard().then(renderAll));
setBoardSwitched(() => { savePrefs(); subscribeBoard(state.activeBoardId); });
setActivityWriter((boardId, row) => {
  // Activity is a nicety; a failure here must never trigger a board reload.
  api.insertActivity(boardId, row).catch(err => console.warn('[flowlane] activity not recorded', err));
});
setReloaders({
  boardReloader: reloadBoard,
  workspaceReloader: async () => { await loadWorkspace(); subscribeBoard(state.activeBoardId); }
});

initAuthUI();
initChatWidget();
initModals();
initDragDrop();
loadPrefs();
applyTheme();

supabase.auth.onAuthStateChange((event, session) => {
  // init() handles the very first session; letting INITIAL_SESSION through too
  // would bootstrap the workspace twice.
  if (event === 'INITIAL_SESSION' || event === 'USER_UPDATED') return;
  if (event === 'TOKEN_REFRESHED'){
    // Keeps the realtime socket authorised after a refresh or a long sleep.
    if (session) supabase.realtime.setAuth(session.access_token);
    return;
  }
  if (session){
    if (session.user.id === state.me) return;   // already running as this user
    enterApp(session);
  } else if (state.me){
    leaveApp();
  }
});

// Heal the channel after the tab has been in the background.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.me && state.activeBoardId){
    reloadBoard().then(safeRepaint);
  }
});

(async function init(){
  const { data: { session } } = await supabase.auth.getSession();
  if (session) await enterApp(session);
  else { renderAll(); openGate(); }
})();
