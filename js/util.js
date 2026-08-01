/* ============================================================
   UTILITIES
   Pure helpers with no knowledge of application state.
   ============================================================ */
export const $  = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/** Ids are uuids now so the client can insert optimistically and still match the row. */
export const uid = () => {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
};

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const clone = o => JSON.parse(JSON.stringify(o));
export const todayStr = () => new Date().toISOString().slice(0,10);

export function fmtDate(d){
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  const opts = { month:'short', day:'numeric' };
  if (dt.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString(undefined, opts);
}
export function relTime(ts){
  const s = (Date.now() - ts)/1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s/60) + 'm ago';
  if (s < 86400) return Math.floor(s/3600) + 'h ago';
  if (s < 604800) return Math.floor(s/86400) + 'd ago';
  return new Date(ts).toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
export const initials = n =>
  String(n || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase() || '?';

/* ============================================================
   TOASTS
   ============================================================ */
export function toast(msg, actionLabel, onAction, ms = 5000){
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = '<span class="msg">' + msg + '</span>';
  if (actionLabel){
    const b = document.createElement('button');
    b.textContent = actionLabel;
    b.onclick = () => { onAction(); close(); };
    el.appendChild(b);
  }
  const x = document.createElement('button');
  x.innerHTML = '<svg class="icon icon-sm" style="color:#fff;opacity:.6"><use href="#i-x"/></svg>';
  x.onclick = close;
  el.appendChild(x);
  $('#toasts').appendChild(el);
  const timer = setTimeout(close, ms);
  function close(){ clearTimeout(timer); el.classList.add('out'); setTimeout(()=>el.remove(), 240); }
  return close;
}
