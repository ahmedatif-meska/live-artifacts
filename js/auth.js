/* ============================================================
   AUTH
   Email + password only. The sign-in gate reuses the existing
   .overlay / .modal / .field styling, so it needs no new layout CSS.
   ============================================================ */
import { supabase } from './supabaseClient.js';
import { $, esc } from './util.js';
import { state } from './store.js';

let mode = 'signin';                 // 'signin' | 'signup'
let busy = false;

const el = {};
function cache(){
  if (el.overlay) return el;
  el.overlay = $('#authOverlay');
  el.title   = $('#authTitle');
  el.intro   = $('#authIntro');
  el.nameRow = $('#authNameField');
  el.name    = $('#authName');
  el.email   = $('#authEmail');
  el.pass    = $('#authPassword');
  el.error   = $('#authError');
  el.submit  = $('#btnAuthSubmit');
  el.toggle  = $('#btnAuthToggle');
  return el;
}

export const isGateOpen = () => !!$('#authOverlay')?.classList.contains('open');

export function openGate(){
  cache();
  el.overlay.classList.add('open');
  document.body.style.overflow = 'hidden';
  // Freeze the shell behind the gate so nothing is clickable or focusable.
  $('.app')?.setAttribute('inert', '');
  setError('');
  setTimeout(() => el.email.focus(), 80);
}
export function closeGate(){
  cache();
  el.overlay.classList.remove('open');
  document.body.style.overflow = '';
  $('.app')?.removeAttribute('inert');
  el.pass.value = '';
}

function setError(msg){
  cache();
  el.error.innerHTML = msg ? esc(msg) : '';
  el.error.style.display = msg ? 'block' : 'none';
}
function setBusy(v){
  busy = v;
  cache();
  el.submit.disabled = v;
  el.submit.textContent = v ? 'Working…' : (mode === 'signin' ? 'Sign in' : 'Create account');
}
function setMode(next){
  mode = next;
  cache();
  const signup = mode === 'signup';
  el.title.textContent  = signup ? 'Create your Flowlane account' : 'Sign in to Flowlane';
  el.intro.textContent  = signup
    ? 'Boards you create are private until you invite someone to them.'
    : 'Your boards sync across every device you sign in on.';
  el.submit.textContent = signup ? 'Create account' : 'Sign in';
  el.toggle.textContent = signup ? 'I already have an account' : 'Create an account';
  el.nameRow.hidden = !signup;
  el.pass.setAttribute('autocomplete', signup ? 'new-password' : 'current-password');
  setError('');
}

/** Turns Supabase's auth errors into something a person can act on. */
function friendly(err){
  const m = (err?.message || '').toLowerCase();
  if (m.includes('invalid login credentials')) return 'That email and password do not match an account.';
  if (m.includes('email not confirmed'))       return 'Check your inbox and confirm your email address first.';
  if (m.includes('already registered'))        return 'That email already has an account — sign in instead.';
  if (m.includes('password'))                  return 'Passwords need to be at least 6 characters.';
  if (m.includes('rate limit') || m.includes('too many')) return 'Too many attempts. Wait a minute and try again.';
  return err?.message || 'Something went wrong. Try again.';
}

async function submit(){
  if (busy) return;
  cache();
  const email = el.email.value.trim();
  const password = el.pass.value;
  const name = el.name.value.trim();

  if (!email || !password){ setError('Enter your email and password.'); return; }
  if (mode === 'signup' && password.length < 6){ setError('Passwords need to be at least 6 characters.'); return; }

  setBusy(true); setError('');
  try {
    if (mode === 'signin'){
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else {
      // display_name is read by the handle_new_user() trigger.
      const { data, error } = await supabase.auth.signUp({
        email, password, options: { data: { display_name: name || email.split('@')[0] } }
      });
      if (error) throw error;
      if (!data.session){
        setBusy(false);
        setError('Account created. Check your inbox to confirm the address, then sign in.');
        setMode('signin');
        return;
      }
    }
    // onAuthStateChange takes it from here.
  } catch(err){
    setError(friendly(err));
    setBusy(false);
  }
}

export function initAuthUI(){
  cache();
  setMode('signin');
  el.submit.onclick = submit;
  el.toggle.onclick = () => setMode(mode === 'signin' ? 'signup' : 'signin');
  [el.name, el.email, el.pass].forEach(i =>
    i.addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); submit(); } })
  );
}

/** Called once the gate is down so a fresh submit is possible after sign-out. */
export function resetGate(){ setBusy(false); setMode('signin'); }

export const signOut = () => supabase.auth.signOut();

export function adoptSession(session){
  state.me = session?.user?.id || null;
  state.email = session?.user?.email || null;
}
