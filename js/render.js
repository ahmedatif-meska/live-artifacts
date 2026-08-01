/* ============================================================
   RENDERING
   Unchanged in output from the original single-file app. The only
   differences: member data comes from real profiles, activity is
   rebuilt from verb/subject/detail instead of stored HTML, and the
   board rebuild now restores scroll position (a remote update must
   not yank the board back to the left).
   ============================================================ */
import { $, $$, esc, fmtDate, relTime, initials } from './util.js';
import { PRIORITIES, LABELS, labelStyle, COL_DOTS, UNKNOWN_MEMBER } from './constants.js';
import {
  state, ui, board, column, member, boardMembers,
  kindOf, isDone, progressOf, dueState,
  tasksIn, filtersActive
} from './store.js';

/* ------------------------------------------------------------
   ENTRY POINT
   ------------------------------------------------------------ */
export function renderAll(){
  renderChrome();
  renderDashboard();
  renderBoard();
}

/** Narrow screens have no room in the header, so the switcher moves into the page. */
const NARROW = window.matchMedia('(max-width:860px)');
export function placeSwitcher(){
  const sw = $('#boardSwitcher');
  if (!sw) return;
  if (NARROW.matches){
    const slot = $('#page-' + ui.page + ' [data-slot]');
    if (slot && sw.parentElement !== slot) slot.appendChild(sw);
  } else {
    const bar = $('.top-actions');
    if (sw.parentElement !== bar) bar.insertBefore(sw, bar.firstElementChild);
  }
}
NARROW.addEventListener('change', placeSwitcher);

/* ------------------------------------------------------------
   CHROME
   ------------------------------------------------------------ */
export function renderChrome(){
  const b = board();
  $$('.nav-item[data-page]').forEach(n => n.classList.toggle('active', n.dataset.page === ui.page));
  $('#page-home').classList.toggle('active', ui.page === 'home');
  $('#page-board').classList.toggle('active', ui.page === 'board');
  $('#themeLabel').textContent = state.theme === 'dark' ? 'Light mode' : 'Dark mode';
  $('#btnTheme').querySelector('use').setAttribute('href', state.theme === 'dark' ? '#i-sun' : '#i-moon');

  // The profile cache can lag the session by a beat; never let that throw.
  const me = member(state.me) || { name: state.email || '…', color: '#9096AB' };
  $('#meAvatar').textContent = initials(me.name);
  $('#meAvatar').style.background = me.color;
  $('#meName').textContent = me.name;
  $('#dashGreeting').textContent = 'Hello, ' + String(me.name).split(' ')[0];

  if (!b){
    $('#navCount').textContent = '0';
    $('#boardSwitcher').innerHTML = '<option value="__new">+ New board</option>';
    $('#teamAvatars').innerHTML = '';
    $('#archiveCount').textContent = '';
    placeSwitcher();
    return;
  }

  $('#navCount').textContent = b.tasks.filter(t => !t.archived).length;

  const sw = $('#boardSwitcher');
  sw.innerHTML = state.boards.map(x => '<option value="'+x.id+'"'+(x.id===b.id?' selected':'')+'>'+esc(x.name)+'</option>').join('')
               + '<option value="__new">+ New board</option>';

  // Now shows who is actually on this board rather than five hardcoded names.
  $('#teamAvatars').innerHTML = boardMembers().map(m =>
    '<span class="avatar" title="'+esc(m.name)+(m.id===b.ownerId?' · owner':'')+'" style="background:'+m.color+'">'
    + initials(m.name) + '</span>').join('');

  const arch = b.tasks.filter(t => t.archived).length;
  $('#archiveCount').textContent = arch ? ' · ' + arch : '';

  // filter dropdown options that depend on data
  const keep = (sel, v) => { sel.value = v; };
  const fa = $('#fAssignee');
  fa.innerHTML = '<option value="">Anyone</option>'
    + boardMembers().map(m => '<option value="'+m.id+'">'+esc(m.name)+'</option>').join('')
    + '<option value="none">Unassigned</option>';
  keep(fa, ui.assignee);
  const fl = $('#fLabel');
  fl.innerHTML = '<option value="">Any label</option>' + LABELS.map(l => '<option value="'+l.name+'">'+l.name+'</option>').join('');
  keep(fl, ui.label);
  const fs = $('#fStatus');
  fs.innerHTML = '<option value="">Any status</option>' + b.columns.map(c => '<option value="'+c.id+'">'+esc(c.title)+'</option>').join('');
  keep(fs, ui.status);
  [['#fPriority','priority'],['#fDue','due'],['#fSort','sort']].forEach(([s,k]) => $(s).value = ui[k]);
  $$('.toolbar .select').forEach(s => s.classList.toggle('on', !!s.value && s.value !== 'manual'));
  $('#btnClearFilters').hidden = !filtersActive();
  placeSwitcher();
}

/* ------------------------------------------------------------
   DASHBOARD
   ------------------------------------------------------------ */
/**
 * Activity is stored as verb / subject / detail, never as markup.
 * <b> is the only tag the client is allowed to emit, around escaped text.
 */
export function activityHTML(a){
  let s = esc(a.verb) + ' <b>' + esc(a.subject) + '</b>';
  if (a.detail) s += ' to <b>' + esc(a.detail) + '</b>';
  return s;
}

export function renderDashboard(){
  const b = board();
  if (!b){
    $('#statGrid').innerHTML = '';
    $('#activityList').innerHTML = '';
    $('#distribution').innerHTML = '';
    $('#dashSub').textContent = 'Create a board to get started.';
    return;
  }
  const live = b.tasks.filter(t => !t.archived);
  const counts = { todo:0, progress:0, done:0 };
  live.forEach(t => { const c = column(t.colId); if (c) counts[kindOf(c)]++; });
  const overdue = live.filter(t => t.due && !isDone(t) && t.due < new Date().toISOString().slice(0,10)).length;
  const week = Date.now() - 7*864e5;
  const doneWeek = live.filter(t => isDone(t) && t.updatedAt >= week).length;

  const cards = [
    { t:'Total tasks',        n:live.length,     i:'i-layers',   c:'var(--purple)', bg:'var(--purple-soft)', f:b.columns.length + ' columns' },
    { t:'To Do',              n:counts.todo,     i:'i-board',    c:'var(--text-2)', bg:'var(--gray)',        f:'waiting to start' },
    { t:'In Progress',        n:counts.progress, i:'i-clock',    c:'var(--blue)',   bg:'var(--blue-soft)',   f:'being worked on' },
    { t:'Done',               n:counts.done,     i:'i-check',    c:'var(--green)',  bg:'var(--green-soft)',  f:'finished' },
    { t:'Overdue tasks',      n:overdue,         i:'i-alert',    c:'var(--red)',    bg:'var(--red-soft)',    f:overdue ? 'needs attention' : 'nothing late' },
    { t:'Completed this week',n:doneWeek,        i:'i-trend',    c:'var(--amber)',  bg:'var(--amber-soft)',  f:'last 7 days' }
  ];
  $('#statGrid').innerHTML = cards.map(c => `
    <div class="stat">
      <div class="top"><span class="badge" style="background:${c.bg};color:${c.c}"><svg class="icon icon-sm"><use href="#${c.i}"/></svg></span>${c.t}</div>
      <div class="num">${c.n}</div>
      <div class="foot">${c.f}</div>
    </div>`).join('');

  $('#dashSub').textContent = live.length
    ? overdue ? overdue + (overdue === 1 ? ' task is overdue.' : ' tasks are overdue.') + ' The rest is on track.'
              : 'Everything is on schedule across ' + b.columns.length + ' columns.'
    : 'The board is empty. Create your first task to get started.';

  const acts = b.activity.slice(0, 8);
  $('#activityHint').textContent = acts.length ? 'last ' + acts.length : '';
  $('#activityList').innerHTML = acts.length ? acts.map(a => {
    const m = member(a.who) || UNKNOWN_MEMBER;
    return `<li>
      <span class="avatar sm" style="background:${m.color}">${initials(m.name)}</span>
      <span class="txt"><b>${esc(String(m.name).split(' ')[0])}</b> ${activityHTML(a)}<time>${relTime(a.at)}</time></span>
    </li>`;
  }).join('') : '<div class="empty"><h4>No activity yet</h4>Changes you make to the board show up here.</div>';

  const total = counts.todo + counts.progress + counts.done || 1;
  const rows = [
    { n:'To Do', v:counts.todo, c:'#9096AB' },
    { n:'In Progress', v:counts.progress, c:'var(--blue)' },
    { n:'Done', v:counts.done, c:'var(--green)' }
  ];
  $('#distribution').innerHTML = rows.map(r => `
    <div class="dist-row">
      <div class="lab"><span>${r.n}</span><span>${r.v} · ${Math.round(r.v/total*100)}%</span></div>
      <div class="track"><div class="fill" style="width:${r.v/total*100}%;background:${r.c}"></div></div>
    </div>`).join('');
}

/* ------------------------------------------------------------
   BOARD
   ------------------------------------------------------------ */
export function taskHTML(t){
  const m = member(t.assignee);
  const done = t.checklist.filter(k=>k.done).length;
  const ds = dueState(t);
  return `<article class="task" draggable="true" data-id="${t.id}" tabindex="0">
    ${t.labels.length ? '<div class="labels">' + t.labels.map(l => {
        const s = labelStyle(l);
        return '<span class="tag" style="background:'+s.bg+';color:'+s.color+'">'+esc(l)+'</span>';
      }).join('') + '</div>' : ''}
    <h4 data-title spellcheck="false">${esc(t.title)}</h4>
    ${t.desc ? '<p class="desc">'+esc(t.desc)+'</p>' : ''}
    ${t.checklist.length ? '<div class="mini-track" title="'+done+' of '+t.checklist.length+' done"><i style="width:'+progressOf(t)+'%"></i></div>' : ''}
    <div class="task-foot">
      <span class="prio p-${t.priority}"><i></i>${PRIORITIES[t.priority]}</span>
      ${t.due ? '<span class="meta '+ds+'"><svg class="icon icon-sm" style="width:13px;height:13px"><use href="#i-calendar"/></svg>'+fmtDate(t.due)+'</span>' : ''}
      <span class="right">
        ${t.checklist.length ? '<span class="meta"><svg class="icon icon-sm" style="width:13px;height:13px"><use href="#i-check"/></svg>'+done+'/'+t.checklist.length+'</span>' : ''}
        ${t.comments.length ? '<span class="meta"><svg class="icon icon-sm" style="width:13px;height:13px"><use href="#i-msg"/></svg>'+t.comments.length+'</span>' : ''}
        ${t.attachments.length ? '<span class="meta"><svg class="icon icon-sm" style="width:13px;height:13px"><use href="#i-clip"/></svg>'+t.attachments.length+'</span>' : ''}
        ${m ? '<span class="avatar sm" title="'+esc(m.name)+'" style="background:'+m.color+'">'+initials(m.name)+'</span>'
            : '<span class="avatar sm" title="Unassigned" style="background:var(--gray);color:var(--text-3)"><svg class="icon" style="width:12px;height:12px"><use href="#i-user"/></svg></span>'}
      </span>
    </div>
  </article>`;
}

export function renderBoard(){
  const boardEl = $('#board');
  const b = board();
  if (!b){
    $('#boardTitle').textContent = '';
    $('#boardSub').textContent = '';
    boardEl.innerHTML = '';
    return;
  }
  $('#boardTitle').textContent = b.name;
  const shown = b.columns.reduce((n,c) => n + tasksIn(c.id).length, 0);
  const live = b.tasks.filter(t => !t.archived).length;
  $('#boardSub').textContent = filtersActive()
    ? 'Showing ' + shown + ' of ' + live + ' tasks'
    : live + (live === 1 ? ' task' : ' tasks') + ' across ' + b.columns.length + ' columns';

  // A collaborator's edit rebuilds this innerHTML; without this the board
  // would jump back to the far left and every column to the top.
  const scrollX = boardEl.scrollLeft;
  const tops = new Map($$('.col-body', boardEl).map(el => [el.closest('.column').dataset.id, el.scrollTop]));

  boardEl.innerHTML = b.columns.map((c, i) => {
    const list = tasksIn(c.id);
    const all = b.tasks.filter(t => t.colId === c.id && !t.archived).length;
    return `<section class="column${c.collapsed ? ' collapsed' : ''}" data-id="${c.id}">
      <header class="col-head">
        <span class="col-title-wrap">
          <span class="col-dot" style="background:${COL_DOTS[i % COL_DOTS.length]}"></span>
          <span class="col-title" contenteditable="true" spellcheck="false" data-col-title>${esc(c.title)}</span>
          <span class="col-count">${all}</span>
        </span>
        <span class="col-actions">
          <button class="icon-btn" data-col-add title="Add task"><svg class="icon icon-sm"><use href="#i-plus"/></svg></button>
          <button class="icon-btn" data-col-menu title="Column options"><svg class="icon icon-sm"><use href="#i-dots"/></svg></button>
        </span>
        ${c.collapsed ? '<button class="icon-btn" data-col-expand title="Expand"><svg class="icon icon-sm"><use href="#i-chev-r"/></svg></button>' : ''}
      </header>
      <div class="col-body" data-col-body>
        ${list.map(taskHTML).join('') || '<div class="col-empty">'+(all ? 'No tasks match the current filters.' : 'Drop a task here or add one below.')+'</div>'}
      </div>
      <div class="col-add"><button class="btn" data-col-add><svg class="icon icon-sm"><use href="#i-plus"/></svg>Add task</button></div>
    </section>`;
  }).join('') + '<button class="add-column" id="btnAddColumn"><svg class="icon icon-sm"><use href="#i-plus"/></svg>Add column</button>';

  boardEl.scrollLeft = scrollX;
  $$('.column', boardEl).forEach(c => {
    const t = tops.get(c.dataset.id);
    if (t) c.querySelector('.col-body').scrollTop = t;
  });
}

export function applyTheme(){
  document.documentElement.dataset.theme = state.theme;
}

/* ------------------------------------------------------------
   FLOATING MENU
   ------------------------------------------------------------ */
const menuEl = $('#menu');
export function openMenu(x, y, items){
  menuEl.innerHTML = items.map((it, i) => {
    if (it.sep) return '<div class="sep"></div>';
    if (it.header) return '<div class="menu-label">'+esc(it.header)+'</div>';
    if (it.note)   return '<div class="menu-note">'+esc(it.note)+'</div>';
    return '<button data-i="'+i+'"'+(it.danger?' class="danger"':'')+'>'
      + (it.icon ? '<svg class="icon icon-sm"><use href="#'+it.icon+'"/></svg>' : '<span style="width:15px"></span>')
      + esc(it.label) + (it.check ? '<svg class="icon icon-sm" style="margin-left:auto;color:var(--purple)"><use href="#i-check"/></svg>' : '') + '</button>';
  }).join('');
  menuEl.classList.add('open');
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.max(12, Math.min(x, innerWidth - r.width - 12)) + 'px';
  menuEl.style.top  = Math.max(12, Math.min(y, innerHeight - r.height - 12)) + 'px';
  menuEl.onclick = e => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    closeMenu();
    items[+b.dataset.i].onClick?.();
  };
}
export const closeMenu = () => menuEl.classList.remove('open');
document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu')) closeMenu(); }, true);
addEventListener('resize', closeMenu);

/* ------------------------------------------------------------
   OVERLAYS
   #authOverlay carries [data-nodismiss]: it is a gate, not a dialog.
   ------------------------------------------------------------ */
export function openOverlay(sel){
  closeOverlays();
  $(sel).classList.add('open');
  document.body.style.overflow = 'hidden';
}
export function closeOverlays(){
  $$('.overlay.open:not([data-nodismiss])').forEach(o => o.classList.remove('open'));
  if (!$$('.overlay.open').length) document.body.style.overflow = '';
}
$$('.overlay:not([data-nodismiss])').forEach(o => {
  o.addEventListener('click', e => { if (e.target === o || e.target.closest('[data-close]')) closeOverlays(); });
});
