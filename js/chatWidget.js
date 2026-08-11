/* ============================================================
   CHAT WIDGET
   Floating assistant panel. Sends messages to the "chat-widget"
   Supabase Edge Function, which forwards them to an n8n webhook
   backed by a shared knowledge-base AI agent and relays the reply.
   ============================================================ */
import { supabase } from './supabaseClient.js';
import { $ } from './util.js';

let busy = false;
const el = {};
function cache(){
  if (el.root) return el;
  el.root     = $('#chatWidget');
  el.launcher = $('#chatLauncher');
  el.panel    = $('#chatPanel');
  el.close    = $('#chatClose');
  el.body     = $('#chatBody');
  el.form     = $('#chatForm');
  el.input    = $('#chatInput');
  el.send     = $('#chatSend');
  return el;
}

function addMessage(text, cls){
  cache();
  const div = document.createElement('div');
  div.className = 'chat-msg ' + cls;
  div.textContent = text;
  el.body.appendChild(div);
  el.body.scrollTop = el.body.scrollHeight;
  return div;
}

function setBusy(v){
  busy = v;
  cache();
  el.input.disabled = v;
  el.send.disabled = v;
}

async function sendMessage(){
  cache();
  const text = el.input.value.trim();
  if (!text || busy) return;
  el.input.value = '';
  addMessage(text, 'user');
  setBusy(true);
  const typing = addMessage('Thinking…', 'typing');
  try {
    const { data, error } = await supabase.functions.invoke('chat-widget', { body: { message: text } });
    typing.remove();
    if (error) throw error;
    addMessage(data?.reply || "Sorry, I didn't get a response.", 'bot');
  } catch(err){
    typing.remove();
    console.error('[flowlane] chat widget error', err);
    addMessage('Something went wrong reaching the assistant. Try again in a moment.', 'error');
  } finally {
    setBusy(false);
    el.input.focus();
  }
}

export function initChatWidget(){
  cache();
  el.launcher.onclick = () => {
    el.root.classList.toggle('open');
    if (el.root.classList.contains('open')) setTimeout(() => el.input.focus(), 80);
  };
  el.close.onclick = () => el.root.classList.remove('open');
  el.form.addEventListener('submit', e => { e.preventDefault(); sendMessage(); });
}

export function showChatWidget(){ cache(); el.root.hidden = false; }
export function hideChatWidget(){ cache(); el.root.hidden = true; el.root.classList.remove('open'); }
