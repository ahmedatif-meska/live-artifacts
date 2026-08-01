/* ============================================================
   CONSTANTS
   ============================================================ */
export const PRIORITIES = { urgent:'Urgent', high:'High', medium:'Medium', low:'Low' };
export const PRIORITY_RANK = { urgent:0, high:1, medium:2, low:3 };

export const LABELS = [
  { name:'Design',   color:'#6C5CE7', bg:'#EFECFF' },
  { name:'Frontend', color:'#3C8DF0', bg:'#E7F1FE' },
  { name:'Backend',  color:'#00B894', bg:'#E1F7F1' },
  { name:'Bug',      color:'#FF5C68', bg:'#FFE8EA' },
  { name:'Research', color:'#F0A93B', bg:'#FDF1DF' },
  { name:'Content',  color:'#E84393', bg:'#FDE9F3' },
  { name:'QA',       color:'#00A8B5', bg:'#E0F5F7' }
];
export const labelStyle = n => LABELS.find(l => l.name === n) || { color:'#5A5F73', bg:'#F5F6FA' };

export const COL_DOTS = ['#9096AB','#3C8DF0','#00B894','#6C5CE7','#F0A93B','#E84393'];

/** Shown when a task references a profile we cannot see (e.g. removed from the board). */
export const UNKNOWN_MEMBER = { id:null, name:'Someone', color:'#9096AB' };
