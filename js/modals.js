/* ============================================================
   MODALS
   The task modal keeps its original draft-based behaviour: nothing
   is written until Save, and Cancel discards. Checklist, comments
   and attachments live on the task row as JSONB, so the whole draft
   still saves in one write.
   ============================================================ */
import { $, uid, esc, clone, relTime, initials, toast } from './util.js';
import { LABELS, UNKNOWN_MEMBER } from './constants.js';
import { state, board, task, column, member, boardMembers } from './store.js';
import { openOverlay, closeOverlays } from './render.js';
import { createTask, updateTaskFromDraft, duplicateTask, archiveTask, deleteTask } from './actions.js';

let draft = null;          // working copy while the modal is open
let draftOriginal = null;  // for the changed-fields diff on save
let draftIsNew = true;

export const isTaskModalOpen = () => $('#taskOverlay').classList.contains('open');

function blankTask(colId){
  return { id:uid(), colId: colId || board()?.columns[0]?.id, title:'', desc:'', priority:'medium',
           assignee:null, due:'', labels:[], checklist:[], comments:[], attachments:[],
           archived:false, position:0, createdAt:Date.now(), updatedAt:Date.now() };
}

export function openTaskModal(id, colId){
  const b = board();
  if (!b) return;
  if (!b.columns.length){ toast('Add a column before creating tasks'); return; }
  const existing = id ? task(id) : null;
  draftIsNew = !existing;
  draft = existing ? clone(existing) : blankTask(colId);
  draftOriginal = existing ? clone(existing) : null;

  $('#taskModalTitle').textContent = draftIsNew ? 'Create task' : 'Task details';
  $('#btnSaveTask').textContent = draftIsNew ? 'Create task' : 'Save changes';
  ['#btnDuplicate','#btnArchiveTask','#btnDeleteTask'].forEach(s => $(s).hidden = draftIsNew);
  $('#editOnly').hidden = draftIsNew;

  $('#tTitle').value = draft.title;
  $('#tDesc').value  = draft.desc;
  $('#tPriority').value = draft.priority;
  $('#tDue').value = draft.due || '';
  $('#tAssignee').innerHTML = '<option value="">Unassigned</option>' +
    boardMembers().map(m => '<option value="'+m.id+'">'+esc(m.name)+'</option>').join('');
  $('#tAssignee').value = draft.assignee || '';
  $('#tColumn').innerHTML = b.columns.map(c => '<option value="'+c.id+'">'+esc(c.title)+'</option>').join('');
  $('#tColumn').value = draft.colId;

  renderLabelPicker(); renderChecklist(); renderAttachments(); renderComments();
  openOverlay('#taskOverlay');
  setTimeout(() => $('#tTitle').focus(), 60);
}

export function renderLabelPicker(){
  $('#tLabels').innerHTML = LABELS.map(l => {
    const on = draft.labels.includes(l.name);
    return '<button type="button" class="label-opt'+(on?' on':'')+'" data-label="'+l.name+'"'
      + (on ? ' style="background:'+l.bg+';color:'+l.color+'"' : '') + '>'+l.name+'</button>';
  }).join('');
}
export function renderChecklist(){
  const done = draft.checklist.filter(k=>k.done).length;
  $('#checkProgress').textContent = draft.checklist.length ? '· ' + done + ' of ' + draft.checklist.length + ' done' : '';
  $('#tChecklist').innerHTML = draft.checklist.map(k =>
    `<label class="check-item${k.done?' done':''}">
      <input type="checkbox" data-check="${k.id}"${k.done?' checked':''} />
      <span contenteditable="true" data-check-text="${k.id}" spellcheck="false">${esc(k.text)}</span>
      <button type="button" class="icon-btn plain" style="width:26px;height:26px" data-check-del="${k.id}"><svg class="icon icon-sm"><use href="#i-x"/></svg></button>
    </label>`).join('') || '<div class="col-empty" style="border-style:dashed">No checklist items yet.</div>';
}
export function renderAttachments(){
  $('#tAttachments').innerHTML = draft.attachments.map(a =>
    `<div class="attach"><svg class="icon icon-sm"><use href="#i-clip"/></svg>${esc(a.name)}
      <span style="color:var(--text-3)">${a.size ? Math.max(1,Math.round(a.size/1024))+' KB' : ''}</span>
      <button type="button" data-attach-del="${a.id}"><svg class="icon icon-sm"><use href="#i-trash"/></svg></button></div>`
  ).join('') || '<div class="col-empty" style="border-style:dashed">No files attached.</div>';
}
export function renderComments(){
  $('#commentCount').textContent = draft.comments.length ? '· ' + draft.comments.length : '';
  $('#tComments').innerHTML = draft.comments.map(c => {
    const m = member(c.author) || UNKNOWN_MEMBER;
    return `<div class="comment"><span class="avatar sm" style="background:${m.color}">${initials(m.name)}</span>
      <div class="body"><b>${esc(m.name)}</b><time>${relTime(c.at)}</time><div>${esc(c.text)}</div></div></div>`;
  }).join('') || '<div class="col-empty" style="border-style:dashed">No comments yet.</div>';
}

function readDraft(){
  draft.title    = $('#tTitle').value.trim();
  draft.desc     = $('#tDesc').value.trim();
  draft.priority = $('#tPriority').value;
  draft.assignee = $('#tAssignee').value || null;
  draft.due      = $('#tDue').value;
  draft.colId    = $('#tColumn').value;
}

export function saveTaskModal(){
  readDraft();
  if (!draft.title){ $('#tTitle').focus(); toast('Give the task a title first'); return; }
  if (draftIsNew) createTask(draft);
  else updateTaskFromDraft(draft, draftOriginal);
  closeOverlays();
}

/* ------------------------------------------------------------
   ARCHIVE
   ------------------------------------------------------------ */
export function openArchive(){
  const b = board();
  const items = b ? b.tasks.filter(t => t.archived) : [];
  $('#archiveBody').innerHTML = items.length ? items.map(t =>
    `<div class="attach" style="padding:12px"><svg class="icon icon-sm"><use href="#i-archive"/></svg>
      <span style="flex:1">${esc(t.title)}</span>
      <button class="btn btn-ghost" data-restore="${t.id}">Restore</button>
      <button class="icon-btn plain" data-purge="${t.id}"><svg class="icon icon-sm"><use href="#i-trash"/></svg></button></div>`
  ).join('') : '<div class="empty"><h4>The archive is empty</h4>Archived tasks are kept here until you restore or delete them.</div>';
  openOverlay('#archiveOverlay');
}

/* ------------------------------------------------------------
   WIRING
   ------------------------------------------------------------ */
export function initModals(){
  $('#archiveBody').addEventListener('click', e => {
    const r = e.target.closest('[data-restore]'), p = e.target.closest('[data-purge]');
    if (r){ archiveTask(r.dataset.restore, false); openArchive(); }
    if (p){ deleteTask(p.dataset.purge); openArchive(); }
  });

  $('#tLabels').addEventListener('click', e => {
    const b = e.target.closest('[data-label]'); if (!b) return;
    const n = b.dataset.label;
    const i = draft.labels.indexOf(n);
    i > -1 ? draft.labels.splice(i,1) : draft.labels.push(n);
    renderLabelPicker();
  });

  $('#btnAddCheck').onclick = addCheckItem;
  $('#checkInput').addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); addCheckItem(); } });

  $('#tChecklist').addEventListener('change', e => {
    const c = e.target.closest('[data-check]'); if (!c) return;
    const k = draft.checklist.find(k => k.id === c.dataset.check);
    if (k) k.done = c.checked;
    renderChecklist();
  });
  $('#tChecklist').addEventListener('click', e => {
    const d = e.target.closest('[data-check-del]'); if (!d) return;
    e.preventDefault();
    draft.checklist = draft.checklist.filter(k => k.id !== d.dataset.checkDel);
    renderChecklist();
  });
  $('#tChecklist').addEventListener('blur', e => {
    const s = e.target.closest?.('[data-check-text]'); if (!s) return;
    const k = draft.checklist.find(k => k.id === s.dataset.checkText);
    if (k) k.text = s.textContent.trim() || k.text;
  }, true);

  $('#btnAttach').onclick = () => $('#fileAttach').click();
  $('#fileAttach').onchange = e => {
    [...e.target.files].forEach(f => draft.attachments.push({ id:uid(), name:f.name, size:f.size }));
    e.target.value = ''; renderAttachments();
    toast('Files are linked by name — nothing is uploaded');
  };
  $('#tAttachments').addEventListener('click', e => {
    const d = e.target.closest('[data-attach-del]'); if (!d) return;
    draft.attachments = draft.attachments.filter(a => a.id !== d.dataset.attachDel);
    renderAttachments();
  });

  $('#btnAddComment').onclick = addComment;
  $('#commentInput').addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); addComment(); } });

  $('#btnSaveTask').onclick = saveTaskModal;
  $('#btnDuplicate').onclick   = () => { const id = draft.id; closeOverlays(); duplicateTask(id); };
  $('#btnArchiveTask').onclick = () => { const id = draft.id; closeOverlays(); archiveTask(id, true); };
  $('#btnDeleteTask').onclick  = () => { const id = draft.id; closeOverlays(); deleteTask(id); };
}

function addCheckItem(){
  const v = $('#checkInput').value.trim(); if (!v) return;
  draft.checklist.push({ id:uid(), text:v, done:false });
  $('#checkInput').value = '';
  renderChecklist(); $('#checkInput').focus();
}
function addComment(){
  const v = $('#commentInput').value.trim(); if (!v) return;
  draft.comments.push({ id:uid(), author:state.me, text:v, at:Date.now() });
  $('#commentInput').value = ''; renderComments();
}
