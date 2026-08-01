/* ============================================================
   DRAG AND DROP
   Native HTML5 DnD, unchanged in feel. The drop handler now reports
   the ids of the cards the placeholder landed between instead of an
   index — the rendered list is filtered and sorted, so an index into
   it does not address the same slot in the underlying data.
   ============================================================ */
import { $, $$ } from './util.js';
import { setDragging, flushRepaint } from './store.js';
import { moveTask, reorderColumns } from './actions.js';

const boardEl = $('#board');
let dragTaskId = null, dragColId = null;

const placeholder = document.createElement('div');
placeholder.className = 'placeholder';

export const isDragging = () => !!(dragTaskId || dragColId);

function afterElement(container, y){
  const els = [...container.querySelectorAll('.task:not(.dragging)')];
  let best = { off: -Infinity, el: null };
  els.forEach(el => {
    const box = el.getBoundingClientRect();
    const off = y - box.top - box.height/2;
    if (off < 0 && off > best.off) best = { off, el };
  });
  return best.el;
}

/** The real cards either side of the placeholder, skipping the one being dragged. */
function neighbourIds(){
  const usable = el => el?.classList?.contains('task') && !el.classList.contains('dragging');
  let p = placeholder.previousElementSibling;
  while (p && !usable(p)) p = p.previousElementSibling;
  let n = placeholder.nextElementSibling;
  while (n && !usable(n)) n = n.nextElementSibling;
  return { prevId: p?.dataset.id || null, nextId: n?.dataset.id || null };
}

export function cleanupDrag(){
  placeholder.remove();
  $$('.task.dragging').forEach(el => el.classList.remove('dragging'));
  $$('.column.col-dragging').forEach(el => { el.classList.remove('col-dragging'); el.draggable = false; });
  $$('.col-body.over').forEach(el => el.classList.remove('over'));
  $$('.col-empty').forEach(el => el.style.display = '');
  dragTaskId = null; dragColId = null;
  setDragging(false);
  flushRepaint();          // a collaborator's update may have been waiting on this
}

export function initDragDrop(){
  boardEl.addEventListener('dragstart', e => {
    const card = e.target.closest('.task');
    if (card){
      dragTaskId = card.dataset.id;
      setDragging(true);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragTaskId);
      setTimeout(() => card.classList.add('dragging'), 0);
      return;
    }
    const col = e.target.closest('.column');
    if (col){
      dragColId = col.dataset.id;
      setDragging(true);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragColId);
      setTimeout(() => col.classList.add('col-dragging'), 0);
    }
  });

  boardEl.addEventListener('dragover', e => {
    if (dragTaskId){
      const colEl = e.target.closest('.column');
      const body = colEl && !colEl.classList.contains('collapsed') ? colEl.querySelector('.col-body') : null;
      if (!body) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      body.classList.add('over');
      $$('.col-body.over').forEach(b => { if (b !== body) b.classList.remove('over'); });
      const empty = body.querySelector('.col-empty');
      if (empty) empty.style.display = 'none';
      const after = afterElement(body, e.clientY);
      if (after) body.insertBefore(placeholder, after); else body.appendChild(placeholder);
    } else if (dragColId){
      e.preventDefault();
      const over = e.target.closest('.column');
      const dragged = $('.column.col-dragging');
      if (over && dragged && over !== dragged){
        const r = over.getBoundingClientRect();
        boardEl.insertBefore(dragged, e.clientX < r.left + r.width/2 ? over : over.nextSibling);
      }
    }
  });

  boardEl.addEventListener('drop', e => {
    e.preventDefault();
    if (dragTaskId){
      const id = dragTaskId;
      const body = placeholder.parentElement;
      if (body){
        const colId = body.closest('.column').dataset.id;
        const between = neighbourIds();
        cleanupDrag();
        moveTask(id, colId, between);
        const el = $('.task[data-id="'+id+'"]');
        if (el) el.classList.add('flash');
      }
    } else if (dragColId){
      const order = $$('.column', boardEl).map(c => c.dataset.id);
      cleanupDrag();
      reorderColumns(order);
    }
    cleanupDrag();
  });

  boardEl.addEventListener('dragend', cleanupDrag);
  boardEl.addEventListener('dragleave', e => {
    const body = e.target.closest?.('.col-body');
    if (body && !body.contains(e.relatedTarget)) body.classList.remove('over');
  });
  addEventListener('pointerup', () =>
    $$('.column[draggable="true"]').forEach(c => { if (!c.classList.contains('col-dragging')) c.draggable = false; }));

  // the column header doubles as the drag handle
  boardEl.addEventListener('pointerdown', e => {
    const head = e.target.closest('.col-head');
    const col = e.target.closest('.column');
    if (head && col && !e.target.closest('[contenteditable="true"], button')) col.draggable = true;
  });
}
