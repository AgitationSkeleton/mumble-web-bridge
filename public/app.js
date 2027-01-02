import { MSG, MSG_NAME, decode, encode, frame, parseVoice, buildVoice, VOICE_OPUS } from './proto.js';
import { voiceSupport, VoiceOut, VoiceIn } from './audio.js';
import { underwater } from './underwater.js';
import { MessageSounds, Speaker, speakerGain } from './listening.js';
import { SITE } from './config.js';

const $ = (s) => document.querySelector(s);
const TEAM_ICONS = SITE.channelIcons || {};
// apply site text/links from config.js (textContent / validated href only)
if (SITE.title) document.title = SITE.title;
for (const el of document.querySelectorAll('[data-site]')) { const v = SITE[el.dataset.site]; if (typeof v === 'string' && v) el.textContent = v; else if (v === '') el.closest('p,a,li')?.setAttribute('hidden', ''); }
for (const el of document.querySelectorAll('[data-site-href]')) {
  const v = SITE[el.dataset.siteHref];
  if (typeof v === 'string' && /^(https?:|mumble:)/i.test(v)) el.href = v; else el.hidden = true;
}
const NAME_RE = /^[-=\p{L}\p{N}_\[\]{}()@|.]+$/u;   // Murmur's default username rule
const REJECT = { 1: 'Wrong client version', 2: 'Invalid nickname', 3: 'Wrong certificate or password for a registered name', 4: 'Wrong server password', 5: 'That nickname is already in use', 6: 'The server is full', 7: 'A certificate is required', 8: 'Authenticator failure' };
const DENY = { 3: 'Invalid channel name', 4: 'Message too long', 6: 'Temporary channel', 7: 'You need a certificate for that', 8: 'Invalid nickname', 9: 'That channel is full' };

// ---------- persisted settings (per browser, best effort) ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('mw.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('mw.' + k, JSON.stringify(v)); } catch {} },
};
const settings = { mode: store.get('mode', 'vad'), thr: store.get('thr', -45), vol: store.get('vol', 100) };
const themes = new Map([
  ['ocean', 'Animated Underwater'],
  ['redchanit', 'REDchanit'],
  ['viosarcade', "Vio's Arcade"],
  ['yotsuba', '4chan Yotsuba B'],
  ['classic', 'Windows 98 Classic'],
  ['blue', 'Windows XP Luna Blue'],
  ['olive', 'Windows XP Olive Green'],
  ['silver', 'Windows XP Silver'],
  ['embedded', 'Windows XP Embedded'],
  ['royale', 'Windows XP Royale'],
  ['royale-dark', 'Windows XP Royale Dark'],
  ['zune', 'Windows XP Zune'],
  ['steam', 'Old Steam Green'],
  ['dos', 'DOS · White on Black'],
  ['terminal', 'Hacker Terminal · Green on Black'],
  ['signalsim', 'Signal Simulator'],
  ['votv-old', 'VOTV Old'],
  ['votv-new', 'VOTV New'],
  ['temple', 'TempleOS'],
]);
const pickers = document.querySelectorAll('[data-theme-picker]');
const xpThemes = new Set(['blue', 'olive', 'silver', 'embedded', 'royale', 'royale-dark', 'zune']);
const bliss = $('#xp-bliss'), glass = $('#xp-glass');
bliss.checked = store.get('bliss', false);
glass.checked = store.get('blissGlass', true);
function applyWallpaper() {
  const xp = SITE.bliss && xpThemes.has(document.body.dataset.theme);
  $('#xp-options').hidden = !xp;
  glass.disabled = !bliss.checked;
  document.body.classList.toggle('bliss', !!xp && bliss.checked);
  document.body.classList.toggle('glass', !!xp && bliss.checked && glass.checked);
}
for (const [box, key] of [[bliss, 'bliss'], [glass, 'blissGlass']]) {
  box.onchange = () => { store.set(key, box.checked); applyWallpaper(); };
}
function applyTheme(value) {
  const theme = themes.has(value) ? value : 'ocean';
  if (theme === 'ocean') delete document.body.dataset.theme;
  else document.body.dataset.theme = theme;
  applyWallpaper();
  for (const picker of pickers) picker.value = theme;
  const fire = theme === 'redchanit' || theme === 'viosarcade';
  $('#water-options').hidden = !fire && theme !== 'ocean';
  $('#motion-label').textContent = fire ? 'Animated fire' : 'Animated water';
}
for (const picker of pickers) {
  for (const [key, label] of themes) picker.add(new Option(label, key));
  picker.addEventListener('change', () => {
    applyTheme(picker.value);
    store.set('theme', picker.value);
    checkWater();
  });
}
applyTheme(store.get('theme', 'ocean'));
const checkWater = underwater(store);
// local-only listening prefs per remote session: {muted, percent}; never sent to the server
// Saved in this browser so they survive rejoins and reloads: registered users by account id,
// guests by nickname (case-insensitive). Capped to the most recently changed entries.
const PREF_LIMIT = 300;
const savedPrefs = (() => { const v = store.get('userPrefs', {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; })();
function prefKey(session) {
  const u = users.get(session);
  if (!u) return null;
  if (Number.isSafeInteger(u.userId) && u.userId >= 0) return 'id:' + u.userId;
  return u.name ? 'name:' + u.name.toLowerCase() : null;
}
function prefOf(session) {
  const k = prefKey(session);
  const p = k && Object.prototype.hasOwnProperty.call(savedPrefs, k) ? savedPrefs[k] : null;
  return p && typeof p === 'object'
    ? { muted: p.muted === true, percent: Number.isFinite(p.percent) ? Math.min(200, Math.max(0, p.percent)) : 100 }
    : { muted: false, percent: 100 };
}
function savePref(session, lp) {
  const k = prefKey(session);
  if (!k) return;
  delete savedPrefs[k];
  if (lp.muted || lp.percent !== 100) savedPrefs[k] = { muted: lp.muted, percent: lp.percent, t: Date.now() };
  const keys = Object.keys(savedPrefs);
  if (keys.length > PREF_LIMIT) keys.sort((a, b) => (savedPrefs[a].t || 0) - (savedPrefs[b].t || 0)).slice(0, keys.length - PREF_LIMIT).forEach((x) => delete savedPrefs[x]);
  store.set('userPrefs', savedPrefs);
}
let generation = 0;               // bumps on every connection so stale speech never plays
const speaker = new Speaker(store, () => ({ synced, deaf: selfDeaf, transmitting: talking, generation, chatAllowed: policy.text }), () => ctx, SITE.vox === true, SITE.sam === true, Array.isArray(SITE.xpVoices) ? SITE.xpVoices : []);
const sounds = new MessageSounds(speaker);
function speak(kind, text, extra = {}) {
  if (kind === 'chat' && synced && !selfDeaf && !extra.server && !extra.muted && (!extra.self || soundSelf.checked)) playNotification();
  speaker.say({ kind, text, generation, ...extra });
}

// ---------- state ----------
let ws = null, online = false, synced = false;
let me = null;                   // my session id
let channels = new Map();        // id -> channel
let users = new Map();           // session -> user
let selected = null;             // {kind:'chan'|'user', id}
let pingTimer = null;
let ctx = null, vout = null, vin = null;
let selfMute = false, selfDeaf = false, micOk = false;
let seq = 0, pttHeld = false, vadUntil = 0, talking = false;
let msgLimit = 5000;
const support = voiceSupport();
const stats = { voiceIn: 0, voiceOut: 0 };   // read by tests / curious devtools users
window.__mumbleWeb = { stats, gainOf: (sess) => vout?.streams.get(sess)?.gain.gain.value, get users() { return [...users.values()]; }, get decoded() { return vout ? vout.decoded : 0; } };

// ---------- log ----------
const log = $('#log');
function ts() { const d = new Date(); return `[${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}]`; }
function addLine(content, cls = '') {
  const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
  const div = document.createElement('div');
  div.className = 'line ' + cls;
  const t = document.createElement('span'); t.className = 't'; t.textContent = ts() + ' ';
  div.append(t);
  if (content instanceof Node) div.append(content); else div.append(document.createTextNode(content));
  log.append(div);
  while (log.childElementCount > 1000) log.firstElementChild.remove();
  if (stick) log.scrollTop = log.scrollHeight;
}
const sys = (text) => addLine(text, 'sys');
const err = (text) => addLine(text, 'err');

// ---------- HTML sanitizer for server/user rich text ----------
const ALLOWED = new Set(['a', 'b', 'i', 'u', 's', 'strong', 'em', 'br', 'p', 'div', 'span', 'center', 'font', 'img', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'pre', 'code', 'blockquote', 'sub', 'sup', 'small', 'big', 'tt']);
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base', 'audio', 'video', 'title', 'head']);
const SAFE_IMG = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i;
function sanitize(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const frag = document.createDocumentFragment();
  const walk = (src, dst) => {
    for (const n of src.childNodes) {
      if (n.nodeType === 3) { dst.append(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName.toLowerCase();
      if (DROP.has(tag)) continue;
      if (!ALLOWED.has(tag)) { walk(n, dst); continue; }
      const el = document.createElement(tag);
      if (tag === 'a') {
        const href = n.getAttribute('href') || '';
        if (/^(https?:|mumble:)/i.test(href.trim())) { el.href = href.trim(); el.target = '_blank'; el.rel = 'noopener noreferrer nofollow'; }
      } else if (tag === 'img') {
        const src = (n.getAttribute('src') || '').trim();
        if (!SAFE_IMG.test(src)) { dst.append(document.createTextNode('[image]')); continue; }
        el.src = src; el.alt = n.getAttribute('alt') || '';
        for (const a of ['width', 'height']) { const v = n.getAttribute(a); if (v && /^\d{1,4}$/.test(v)) el.setAttribute(a, v); }
      } else if (tag === 'font') {
        const c = n.getAttribute('color');
        if (c && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(c)) el.setAttribute('color', c);
      } else if (tag === 'td' || tag === 'th') {
        for (const a of ['colspan', 'rowspan']) { const v = n.getAttribute(a); if (v && /^\d{1,2}$/.test(v)) el.setAttribute(a, v); }
      }
      const align = n.getAttribute('align');
      if (align && /^(left|right|center)$/i.test(align) && /^(p|div|td|th|h\d)$/.test(tag)) el.setAttribute('align', align);
      walk(n, el);
      dst.append(el);
    }
  };
  walk(doc.body, frag);
  return frag;
}
function escapeHtml(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function linkify(s) { return escapeHtml(s).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"']/gi, (u) => `<a href="${u}">${u}</a>`); }

// ---------- chat markup (display only): >greentext, <pinktext, ==redtext== ----------
const MARKUP_SKIP = new Set(['A', 'CODE', 'PRE', 'TT']);
const MARKUP_BLOCK = new Set(['P', 'DIV', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'CENTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TR', 'HR', 'PRE']);
function redtext(node) {
  for (const n of [...node.childNodes]) {
    if (n.nodeType === 1) { if (!MARKUP_SKIP.has(n.tagName)) redtext(n); continue; }
    if (n.nodeType !== 3 || !n.nodeValue.includes('==')) continue;
    const parts = n.nodeValue.split(/==(?=\S)(.+?)(?<=\S)==/);
    if (parts.length < 3) continue;
    const out = parts.map((p, i) => {
      if (i % 2 === 0) return document.createTextNode(p);
      const s = document.createElement('span'); s.className = 'redtext'; s.textContent = p; return s;
    });
    n.replaceWith(...out);
  }
}
function quoteLines(node) {
  let line = [];
  const flush = () => {
    const text = line.map((n) => n.textContent).join('').trimStart();
    const cls = text.startsWith('>') ? 'greentext' : text.startsWith('<') ? 'pinktext' : '';
    if (cls) { const s = document.createElement('span'); s.className = cls; line[0].before(s); s.append(...line); }
    line = [];
  };
  for (const n of [...node.childNodes]) {
    if (n.nodeType === 1 && (n.tagName === 'BR' || MARKUP_BLOCK.has(n.tagName))) {
      if (line.length) flush();
      if (n.tagName !== 'BR' && n.tagName !== 'PRE') quoteLines(n);
    } else line.push(n);
  }
  if (line.length) flush();
}
function chatMarkup(frag) { redtext(frag); quoteLines(frag); return frag; }

// ---------- connection ----------
function send(name, obj) {
  if (!ws || ws.readyState !== 1) return;
  ws.send(frame(MSG[name], encode(name, obj)));
}

function connect(nick) {
  disconnect(true);
  channels = new Map(); users = new Map(); me = null; synced = false; selected = null;
  renderTree();
  sys('Welcome to Mumble.');
  sys(`Connecting to server ${SITE.serverLabel}.`);
  generation++; speaker.cancel();
  speak('welcome', 'Welcome to Mumble.');
  speak('connecting', `Connecting to server ${SITE.serverLabel}.`);
  setStatus('Connecting…');
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  const sock = new WebSocket(url);
  sock.binaryType = 'arraybuffer';
  ws = sock;
  sock.onmessage = (e) => {
    if (ws !== sock) return;
    if (typeof e.data === 'string') return onControl(JSON.parse(e.data), nick);
    const b = new Uint8Array(e.data);
    if (b.length < 6) return;
    const type = (b[0] << 8) | b[1];
    onMessage(type, b.subarray(6));
  };
  sock.onclose = (e) => {
    if (ws !== sock) return;
    const wasOnline = online;
    const wasSynced = synced;
    goOffline();
    if (e.code === 1006 && !wasOnline && !synced) showConnect('Could not reach the voice bridge. Try again in a moment.');
    else if (e.code === 1013 || e.reason === 'Busy') showConnect('The web bridge is full right now.');
    else if (!document.querySelector('#dlg-connect:not([hidden])')) showConnect(lastReject || 'Disconnected.');
  };
  sock.onerror = () => {};
}
let lastReject = '', lastQueuePos = 0;
let policy = { text: true, links: true, privateMessages: false };   // sent by the bridge
const pendingEcho = [];                     // own chat lines waiting for the bridge's ok

function onControl(m, nick) {
  if (m.t === 'queue') {
    setStatus(`Waiting for a free slot (#${m.pos}, about ${m.eta}s)…`);
    if (m.pos !== lastQueuePos) speak('connecting', `You're number ${m.pos} in line.`);
    if (m.pos !== lastQueuePos) sys(`Lots of people are joining right now; you're #${m.pos} in line (about ${m.eta}s).`);
    lastQueuePos = m.pos;
  } else if (m.t === 'open') {
    lastQueuePos = 0;
    lastReject = '';
    send('Version', { version_v1: (1 << 16) | (4 << 8) | 0, release: SITE.release, os: 'Browser', os_version: navigator.userAgent.slice(0, 120) });
    send('Authenticate', { username: nick, opus: true });
    clearInterval(pingTimer);
    pingTimer = setInterval(() => send('Ping', { timestamp: Date.now() }), 15000);
    online = true;
    updateUi();
  } else if (m.t === 'policy') {
    policy = { text: !!m.text, links: !!m.links, privateMessages: m.privateMessages === true };
    if (!policy.privateMessages && dialogUser && !$('#private-form').hidden) {
      closeUserDialog();
      sys('Private messages have been disabled.');
    }
    updateUi();
  } else if (m.t === 'blocked') {
    if (m.msg) pendingEcho.shift();
    err(m.reason || 'That was blocked.');
  } else if (m.t === 'sent') {
    const line = pendingEcho.shift();
    if (line) {
      addLine(line.wrap);
      speak('chat', 'You said ' + line.text, { self: true, private: line.private });
    }
  } else if (m.t === 'closed') {
    if (!synced && !lastReject) lastReject = m.reason === 'refused'
      ? 'The server refused the connection. You may be banned, or connecting too often; try again later.'
      : 'The server closed the connection.';
  }
}

function disconnect(silent) {
  if (ws) { const w = ws; ws = null; try { w.close(1000); } catch {} }
  goOffline(silent);
}

function goOffline(silent) {
  const was = online;
  online = false; synced = false;
  speaker.cancel(); sounds.stop();
  clearInterval(pingTimer);
  setTransmit(false);
  vin?.stop(); vin = null; micOk = false;
  vout?.close();
  if (was && !silent) { sys('Disconnected from server.'); speak('disconnected', lastReject ? `Disconnected. ${lastReject}` : 'Disconnected from server.'); }
  // like desktop Mumble: an empty channel tree makes the disconnect obvious
  channels = new Map(); users = new Map(); selected = null; me = null;
  renderTree();
  closePopover();
  closeUserDialog();
  pendingEcho.length = 0;
  for (const u of users.values()) u.talkUntil = 0;
  updateUi();
}

function onMessage(type, p) {
  const name = MSG_NAME[type];
  if (type === MSG.UDPTunnel) return onVoice(p);
  let m;
  try { m = decode(name, p); } catch (e) { console.warn('decode', name, e); return; }
  switch (type) {
    case MSG.Reject:
      lastReject = REJECT[m.type] || m.reason || 'Connection rejected.';
      if (m.reason && REJECT[m.type] && m.reason !== REJECT[m.type]) lastReject += ` (${m.reason})`;
      err(lastReject);
      break;
    case MSG.ServerSync: {
      me = m.session; synced = true;
      if (m.max_bandwidth) maxBandwidth = m.max_bandwidth;
      sys('Connected.');
      speak('connected', 'Connected');
      if (m.welcome_text) {
        const wrap = document.createElement('span');
        const d = document.createElement('div'); d.append(sanitize(m.welcome_text));
        wrap.append('Welcome message:', d);
        addLine(wrap, 'sys');
      }
      hideDialog('#dlg-connect');
      setStatus('');
      startAudio();
      break;
    }
    case MSG.ServerConfig:
      if (m.message_length) { msgLimit = m.message_length; $('#chat').maxLength = msgLimit; }
      break;
    case MSG.ChannelState: {
      const c = channels.get(m.channel_id) || { id: m.channel_id, parent: null, name: '', position: 0, links: [] };
      if (m.parent !== undefined) c.parent = m.parent;
      if (m.name !== undefined) c.name = m.name;
      if (m.position !== undefined) c.position = m.position;
      if (m.temporary !== undefined) c.temporary = m.temporary;
      if (m.description !== undefined) c.description = m.description;
      channels.set(c.id, c);
      renderTree();
      break;
    }
    case MSG.ChannelRemove:
      channels.delete(m.channel_id); renderTree(); break;
    case MSG.UserState: onUserState(m); break;
    case MSG.UserRemove: {
      const u = users.get(m.session);
      if (m.session === me) {
        lastReject = m.ban ? `You were banned${m.reason ? ': ' + m.reason : '.'}` : `You were kicked${m.reason ? ': ' + m.reason : '.'}`;
        err(lastReject);
      } else if (u) {
        const kicked = m.actor !== undefined && m.reason !== undefined;
        if (synced) {
          sys(kicked ? `${u.name} was ${m.ban ? 'banned' : 'kicked'}${m.reason ? ': ' + m.reason : ''}` : `${u.name} disconnected.`);
          speak(kicked ? (m.ban ? 'banned' : 'kicked') : 'left', `${u.name} ${kicked ? (m.ban ? 'was banned' : 'was kicked') : 'left'}`);
        }
        vout?.drop(m.session);
        if (popTarget === m.session) closePopover();
      }
      if (u && dialogUser === u) closeUserDialog();
      users.delete(m.session); renderTree();
      break;
    }
    case MSG.TextMessage: {
      const from = users.get(m.actor);
      const wrap = document.createElement('span');
      const who = document.createElement('span'); who.className = 'who';
      const priv = m.session && m.session.length && !(m.channel_id && m.channel_id.length);
      who.textContent = (from ? from.name : 'Server') + (priv ? ' (private)' : '') + ': ';
      const body = chatMarkup(sanitize(m.message || ''));
      // speak the visible text only (sanitized DOM), never the raw markup
      const visible = document.createElement('div'); visible.append(body.cloneNode(true));
      wrap.append(who, body);
      addLine(wrap);
      speak('chat', `${from ? from.name : 'Server'}${priv ? ' privately' : ''} says ${visible.textContent}`,
        { server: m.actor === undefined, self: m.actor === me, private: !!priv, muted: from ? prefOf(from.session).muted : false });
      break;
    }
    case MSG.PermissionDenied:
      err(m.reason || DENY[m.type] || 'Permission denied.');
      break;
    case MSG.CodecVersion:
      if (m.opus === false && synced) err('This server is not using Opus; voice may not work in the browser.');
      break;
  }
}
let maxBandwidth = 0;

function onUserState(m) {
  let u = users.get(m.session);
  const isNew = !u;
  if (!u) u = { session: m.session, name: '', channel: 0, talkUntil: 0 };
  const oldChan = u.channel;
  for (const [k, key] of [['name', 'name'], ['channel_id', 'channel'], ['mute', 'mute'], ['deaf', 'deaf'], ['suppress', 'suppress'], ['self_mute', 'selfMute'], ['self_deaf', 'selfDeaf'], ['user_id', 'userId'], ['priority_speaker', 'priority'], ['recording', 'recording']]) {
    if (m[k] !== undefined) u[key] = m[k];
  }
  if (m.comment !== undefined || m.texture !== undefined || m.comment_hash !== undefined || m.texture_hash !== undefined) updateProfile(u, m);
  users.set(u.session, u);
  if (synced) {
    const chan = channels.get(u.channel);
    if (isNew) { sys(`${u.name} connected${chan && chan.parent !== null && chan.parent !== undefined ? ` to ${chan.name}` : ''}.`); speak('joined', `${u.name} joined`); }
    else if (m.channel_id !== undefined && m.channel_id !== oldChan) {
      if (u.session === me) { sys(`You joined ${chan ? chan.name : 'a channel'}.`); speak('moved', `You joined ${chan ? chan.name : 'a channel'}`); }
      else { sys(`${u.name} moved to ${chan ? chan.name : 'another channel'}.`); speak('moved', `${u.name} moved to ${chan ? chan.name : 'another channel'}`); }
    }
    if (u.session === me && m.actor !== undefined && m.actor !== me) {
      if (m.mute !== undefined) { err(m.mute ? 'You were muted by an admin.' : 'You were unmuted by an admin.'); speak('self', m.mute ? 'You were muted by an admin.' : 'You were unmuted by an admin.'); }
      if (m.deaf !== undefined) { err(m.deaf ? 'You were deafened by an admin.' : 'You were undeafened by an admin.'); speak('self', m.deaf ? 'You were deafened by an admin.' : 'You were undeafened by an admin.'); }
    }
    if (u.session === me && m.suppress !== undefined) { sys(m.suppress ? 'You are suppressed in this channel.' : 'You are no longer suppressed.'); speak('self', m.suppress ? 'You are suppressed.' : 'You are no longer suppressed.'); }
  }
  if (u.session === me) {
    if (m.self_mute !== undefined) selfMute = m.self_mute;
    if (m.self_deaf !== undefined) { selfDeaf = m.self_deaf; vout?.setDeaf(selfDeaf); if (selfDeaf) sounds.stop(); }
    updateUi();
  }
  renderTree();
}

function onVoice(p) {
  const v = parseVoice(p);
  if (!v || v.type !== VOICE_OPUS || v.session === undefined) return;
  const u = users.get(v.session);
  if (u) {
    const was = u.talkUntil > performance.now();
    u.talkUntil = v.terminator ? 0 : performance.now() + 250;
    if (was !== (u.talkUntil > performance.now())) markTalking(u);
  }
  stats.voiceIn++;
  if (vout && !selfDeaf) vout.packet(v.session, v.data);
}

// ---------- audio ----------
async function startAudio() {
  if (!ctx) return;
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch {} }
  if (support.decode) { vout = new VoiceOut(ctx); vout.gainFor = (s) => { const p = prefOf(s); return speakerGain(p.percent, p.muted); }; vout.setVolume(settings.vol / 100); vout.setDeaf(selfDeaf); }
  if (!support.encode || !support.worklet) {
    sys('Your browser can’t send voice here; you can listen and chat.');
    if (!selfMute) toggleMute();
    return;
  }
  vin = new VoiceIn(ctx, {
    onPacket: (data, term) => {
      if (!ws || ws.readyState !== 1) return;
      const pkt = buildVoice(seq, data, term);
      seq = (seq + 2) % 0x10000000;   // 20 ms per packet = two 10 ms sequence steps
      stats.voiceOut++;
      ws.send(frame(MSG.UDPTunnel, pkt));   // UDPTunnel payload is the raw voice packet, no protobuf wrapper
    },
    onLevel: onLevel,
  });
  try {
    await vin.start();
    checkWater();   // re-measure the animated background once voice capture is running
    micOk = true;
    sys(settings.mode === 'ptt' ? 'Microphone ready. Hold "Hold to talk" or Space to talk.' : 'Microphone ready.');
    speak('mic', 'Microphone ready.');
  } catch (e) {
    vin = null; micOk = false;
    err('Microphone unavailable (' + (e.name || e.message) + '). You can still listen and chat.');
    speak('mic', 'Microphone unavailable.');
    if (!selfMute) toggleMute();
  }
  updateUi();
}

function dbOf(rms) { return rms > 0 ? 20 * Math.log10(rms) : -100; }
function onLevel(rms) {
  const db = dbOf(rms);
  const pct = Math.max(0, Math.min(100, (db + 70) / 60 * 100));
  for (const id of ['#tb-meter-bar', '#set-meter-bar']) $(id).style.width = pct + '%';
  if (settings.mode === 'vad' && db > settings.thr) vadUntil = performance.now() + 350;
  const want = canTalk() && (settings.mode === 'cont' || (settings.mode === 'ptt' && pttHeld) || (settings.mode === 'vad' && performance.now() < vadUntil));
  setTransmit(want);
}
function canTalk() {
  const u = users.get(me);
  return online && synced && micOk && !selfMute && !selfDeaf && !(u && (u.mute || u.deaf || u.suppress));
}
function setTransmit(on) {
  if (on === talking) return;
  talking = on;
  vin?.setTransmitting(on);
  if (on) speaker.pauseForTalk(); else speaker.resume();
  $('#tb-meter').classList.toggle('talking', on);
  $('#set-meter').classList.toggle('talking', on);
  $('#tb-ptt').classList.toggle('talking', on);
  const u = users.get(me);
  if (u) markTalking(u);
}
function markTalking(u) {
  const row = document.querySelector(`.node.user[data-s="${u.session}"]`);
  if (row) row.classList.toggle('talking', u.session === me ? talking : u.talkUntil > performance.now());
  if (row && silk.checked) updateIcon(row, u);
}
setInterval(() => { const now = performance.now(); for (const u of users.values()) if (u.session !== me && u.talkUntil && u.talkUntil < now) { u.talkUntil = 0; markTalking(u); } }, 150);

// ---------- self actions ----------
function toggleMute() {
  if (!online) return;
  const selfWasDeaf = selfDeaf;
  if (selfDeaf) { selfDeaf = false; selfMute = false; }
  else selfMute = !selfMute;
  send('UserState', { session: me, self_mute: selfMute, self_deaf: selfDeaf });
  vout?.setDeaf(selfDeaf);
  speak('self', selfMute ? 'Muted.' : selfWasDeaf ? 'Unmuted and undeafened.' : 'Unmuted.');
  updateUi();
}
function toggleDeaf() {
  if (!online) return;
  selfDeaf = !selfDeaf;
  if (selfDeaf) { selfMute = true; speaker.cancel(); sounds.stop(); }
  send('UserState', { session: me, self_mute: selfMute, self_deaf: selfDeaf });
  vout?.setDeaf(selfDeaf);
  speak('self', selfDeaf ? 'Muted and deafened.' : 'Undeafened.');
  updateUi();
}
function joinChannel(id) {
  if (!online || !synced || me === null) return;
  const u = users.get(me);
  if (u && u.channel === id) return;
  send('UserState', { session: me, channel_id: id });
}

// ---------- tree ----------
const tree = $('#tree');
const toolbarIcons = $('#silk-toolbar');
toolbarIcons.checked = store.get('silkToolbar', true) !== false;
function updateToolbarIcons() {
  document.body.classList.toggle('silk-toolbar', toolbarIcons.checked);
}
toolbarIcons.addEventListener('change', () => {
  store.set('silkToolbar', toolbarIcons.checked);
  updateToolbarIcons();
});
updateToolbarIcons();

const silk = $('#silk-icons');
silk.checked = store.get('silkIcons', true) !== false;
silk.addEventListener('change', () => {
  store.set('silkIcons', silk.checked);
  renderTree();
});

function silkIcon(icon, label) {
  const img = document.createElement('img');
  img.className = 'silk';
  img.width = img.height = 16;
  img.src = 'icons/silk/' + icon + '.png';
  img.alt = img.title = label;
  return img;
}

function updateIcon(row, u) {
  const img = row.querySelector('.silk');
  if (!img) return;
  const registered = Number.isSafeInteger(u.userId) && u.userId >= 0 && u.userId < 0xffffffff;
  const admin = registered && (u.userId === 0 || SITE.adminUserIds?.includes(u.userId));
  const role = admin ? 'Server admin' : registered ? 'Registered user' : 'User';
  const muted = u.mute || u.deaf || u.suppress || row.classList.contains('localmute') ||
    (u.session === me ? selfMute || selfDeaf : u.selfMute || u.selfDeaf);
  const speaking = row.classList.contains('talking');
  const key = muted ? 'user_delete' : speaking ? 'user_comment' : admin ? 'user_edit' : registered ? 'user_add' : 'user';
  if (img.dataset.key !== key) {
    img.dataset.key = key;
    img.src = 'icons/silk/' + key + '.png';
  }
  img.alt = img.title = role + (muted ? ', muted' : speaking ? ', speaking' : '');
}
function renderTree() {
  tree.textContent = '';
  const root = channels.get(0);
  if (!root) { updateUi(); return; }
  const kids = new Map();
  for (const c of channels.values()) if (c.id !== 0) { const p = c.parent ?? 0; (kids.get(p) || kids.set(p, []).get(p)).push(c); }
  const inChan = new Map();
  for (const u of users.values()) (inChan.get(u.channel) || inChan.set(u.channel, []).get(u.channel)).push(u);
  const myChan = users.get(me)?.channel;
  const add = (c, depth) => {
    const row = document.createElement('div');
    row.className = 'node chan' + (c.id === 0 ? ' root' : '') + (c.id === myChan ? ' current' : '');
    row.dataset.c = c.id;
    row.setAttribute('role', 'treeitem');
    row.style.paddingLeft = (6 + depth * 16) + 'px';
    if (selected?.kind === 'chan' && selected.id === c.id) row.classList.add('sel');
    const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = c.name || (c.id === 0 ? 'Root' : '');
    if (silk.checked) row.append(silkIcon('transmit_blue', 'Channel'));
    row.append(nm);
    const icon = TEAM_ICONS[(c.name || '').trim().toLowerCase()];
    if (icon) { const img = document.createElement('img'); img.className = 'team'; img.src = icon; img.alt = ''; row.append(img); }
    row.title = c.id === 0 ? '' : 'Double-click to join ' + c.name;
    tree.append(row);
    const list = (inChan.get(c.id) || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    for (const u of list) {
      const ur = document.createElement('div');
      ur.className = 'node user' + (u.session === me ? ' me' : '');
      ur.dataset.s = u.session;
      ur.setAttribute('role', 'treeitem');
      ur.tabIndex = -1;
      ur.style.paddingLeft = (6 + (depth + 1) * 16) + 'px';
      if (selected?.kind === 'user' && selected.id === u.session) ur.classList.add('sel');
      if (u.session === me ? talking : u.talkUntil > performance.now()) ur.classList.add('talking');
      const dot = document.createElement('span'); dot.className = 'dot';
      const n = document.createElement('span'); n.className = 'name'; n.textContent = u.name;
      ur.append(silk.checked ? silkIcon('user', 'User') : dot, n);
      const flags = [];
      if (u.mute) flags.push('server muted'); else if (u.selfMute && !u.selfDeaf) flags.push('muted');
      if (u.deaf) flags.push('server deafened'); else if (u.selfDeaf) flags.push('deafened');
      if (u.suppress) flags.push('suppressed');
      if (u.session !== me) {
        const lp = prefOf(u.session);
        if (lp.muted) { flags.push('muted for you'); ur.classList.add('localmute'); }
        else if (lp.percent !== 100) flags.push(`${lp.percent}% for you`);
      }
      if (u.recording) flags.push('recording');
      if (flags.length) { const f = document.createElement('span'); f.className = 'flags'; f.textContent = '(' + flags.join(', ') + ')'; ur.append(f); }
      updateIcon(ur, u);
      tree.append(ur);
    }
    const sub = (kids.get(c.id) || []).sort((a, b) => (a.position - b.position) || a.name.localeCompare(b.name));
    for (const k of sub) add(k, depth + 1);
  };
  add(root, 0);
  updateUi();
}
tree.addEventListener('click', (e) => {
  const row = e.target.closest('.node');
  if (!row) return;
  selected = row.dataset.c !== undefined ? { kind: 'chan', id: Number(row.dataset.c) } : { kind: 'user', id: Number(row.dataset.s) };
  if (row.tabIndex === -1) row.focus({ preventScroll: true });
  for (const r of tree.querySelectorAll('.sel')) r.classList.remove('sel');
  row.classList.add('sel');
  updateUi();
});
tree.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.node.chan');
  if (row) joinChannel(Number(row.dataset.c));
});

// ---------- right-click panel: per-user local volume/mute, self controls, channel join ----------
// Per-user settings are local only and never sent to the server.
const pop = $('#popover');
let popTarget = null, popKind = null, popGen = 0, popOpenedAt = 0;
function placePopover(x, y) {
  pop.hidden = false;
  const r = pop.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  pop.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  popOpenedAt = performance.now();
}
function showPopSection(kind) {
  $('#pop-profile').hidden = kind === 'chan';
  $('#pop-message').hidden = kind !== 'user' || !policy.privateMessages;
  $('#pop-local').hidden = kind !== 'user';
  $('#pop-selfbox').hidden = kind !== 'self';
  $('#pop-chanbox').hidden = kind !== 'chan';
  $('#pop-tag').textContent = kind === 'user' ? 'User' : kind === 'self' ? 'You' : 'Channel';
}
function openPopover(session, x, y) {
  const u = users.get(session);
  if (!u || !synced) return;
  popGen = generation; popTarget = session; popKind = session === me ? 'self' : 'user';
  $('#pop-name').textContent = u.name;
  showPopSection(popKind);
  if (popKind === 'user') {
    const lp = prefOf(session);
    $('#pop-mute').checked = lp.muted;
    $('#pop-vol').value = lp.percent;
    updatePopLabels();
  } else updateSelfButtons();
  placePopover(x, y);
  (popKind === 'user' ? $('#pop-mute') : $('#pop-selfmute')).focus();
}
function openChannelPopover(id, x, y) {
  const c = channels.get(id);
  if (!c || !synced) return;
  popGen = generation; popTarget = id; popKind = 'chan';
  $('#pop-name').textContent = c.name || 'Root';
  showPopSection('chan');
  const here = users.get(me)?.channel === id;
  $('#pop-join').disabled = here;
  $('#pop-join').textContent = here ? 'You are here' : 'Join channel';
  placePopover(x, y);
  $('#pop-join').focus();
}
function updateSelfButtons() {
  $('#pop-selfmute').textContent = selfMute ? 'Unmute myself' : 'Mute myself';
  $('#pop-selfdeaf').textContent = selfDeaf ? 'Undeafen myself' : 'Deafen myself';
}
function closePopover(restore) {
  if (pop.hidden) return;
  pop.hidden = true;
  const s = popTarget, k = popKind; popTarget = null; popKind = null;
  if (restore && s !== null) document.querySelector(k === 'chan' ? `.node.chan[data-c="${s}"]` : `.node.user[data-s="${s}"]`)?.focus();
}
function popValid() { return popKind === 'user' && popTarget !== null && popGen === generation && users.has(popTarget); }
function updatePopLabels() {
  const v = Number($('#pop-vol').value);
  $('#pop-vol-val').textContent = v + '%';
  $('#pop-warn').hidden = v <= 100;
}
function applyPref(change) {
  if (!popValid()) return closePopover();
  const lp = { ...prefOf(popTarget), ...change };
  lp.percent = Math.min(200, Math.max(0, Math.round(lp.percent / 5) * 5));
  savePref(popTarget, lp);
  vout?.setUserGain(popTarget, speakerGain(lp.percent, lp.muted));
  updatePopLabels();
  renderTree();
}
$('#pop-mute').addEventListener('change', () => applyPref({ muted: $('#pop-mute').checked }));
$('#pop-vol').addEventListener('input', () => applyPref({ percent: Number($('#pop-vol').value) }));
$('#pop-reset').addEventListener('click', () => { $('#pop-vol').value = 100; applyPref({ percent: 100 }); });
$('#pop-selfmute').addEventListener('click', () => { toggleMute(); updateSelfButtons(); });
$('#pop-selfdeaf').addEventListener('click', () => { toggleDeaf(); updateSelfButtons(); });
$('#pop-join').addEventListener('click', () => { if (popKind === 'chan' && popGen === generation) joinChannel(popTarget); closePopover(); });
$('#pop-close').addEventListener('click', () => closePopover(true));
pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePopover(true); } });
pop.addEventListener('click', (e) => e.stopPropagation());
pop.addEventListener('contextmenu', (e) => e.preventDefault());
// close on a normal left click elsewhere; ignore the click some browsers send right after a right-click
document.addEventListener('click', (e) => { if (e.button === 0 && performance.now() - popOpenedAt > 300) closePopover(); });
tree.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.node');
  if (!row || !synced) return;   // empty space keeps the browser menu
  e.preventDefault();
  for (const r of tree.querySelectorAll('.sel')) r.classList.remove('sel');
  row.classList.add('sel');
  if (row.dataset.s !== undefined) { selected = { kind: 'user', id: Number(row.dataset.s) }; openPopover(selected.id, e.clientX + 4, e.clientY + 4); }
  else { selected = { kind: 'chan', id: Number(row.dataset.c) }; openChannelPopover(selected.id, e.clientX + 4, e.clientY + 4); }
  updateUi();
});
function openForSelected() {
  if (!selected) return false;
  const row = document.querySelector(selected.kind === 'user' ? `.node.user[data-s="${selected.id}"]` : `.node.chan[data-c="${selected.id}"]`);
  const r = row ? row.getBoundingClientRect() : { left: 40, bottom: 80 };
  if (selected.kind === 'user') openPopover(selected.id, r.left + 24, r.bottom + 2);
  else openChannelPopover(selected.id, r.left + 24, r.bottom + 2);
  return true;
}
tree.addEventListener('keydown', (e) => {
  if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') { if (openForSelected()) e.preventDefault(); }
});

// Bind the dialog to the original user object, even if a session number is reused.
const userDialog = $('#user-dialog');
let dialogUser = null, profileTimer;
function clearUserDialog() {
  clearTimeout(profileTimer);
  dialogUser = null;
  $('#private-text').value = '';
  $('#private-error').textContent = '';
  $('#user-comment').replaceChildren();
  $('#user-avatar').removeAttribute('src');
}
function closeUserDialog() {
  userDialog.close();
  clearUserDialog();
}
userDialog.addEventListener('cancel', clearUserDialog);
$('#user-close').onclick = closeUserDialog;
function showUser(messaging) {
  const u = users.get(popTarget);
  if (!u || !synced || popGen !== generation || popKind === 'chan' || (messaging && (!popValid() || !policy.text || !policy.privateMessages))) return;
  closePopover(true);
  dialogUser = u;
  $('#user-title').textContent = messaging ? 'Private message to ' + u.name : u.name;
  $('#private-form').hidden = $('#private-send').hidden = !messaging;
  $('#user-profile').hidden = messaging;
  $('#user-close').textContent = messaging ? 'Cancel' : 'Close';
  if (messaging) {
    $('#private-text').maxLength = msgLimit;
  } else {
    renderProfile(u);
    const request = {};
    if (u.needsComment) request.session_comment = [u.session];
    if (u.needsAvatar) request.session_texture = [u.session];
    if (Object.keys(request).length) {
      send('RequestBlob', request);
      profileTimer = setTimeout(() => renderProfile(u, true), 8000);
    }
  }
  userDialog.showModal();
  $(messaging ? '#private-text' : '#user-close').focus();
}
function updateProfile(u, m) {
  if (m.comment_hash !== undefined) {
    u.needsComment = !!m.comment_hash.length;
    u.comment = '';
  }
  if (m.texture_hash !== undefined) {
    u.needsAvatar = !!m.texture_hash.length;
    u.texture = null;
  }
  if (m.comment !== undefined) { u.comment = m.comment; u.needsComment = false; }
  if (m.texture !== undefined) { u.texture = m.texture; u.needsAvatar = false; }
  if (u === dialogUser && !$('#user-profile').hidden) renderProfile(u);
}
function renderProfile(u, expired = false) {
  const img = $('#user-avatar'), status = $('#avatar-status');
  const wait = expired ? 'Unavailable. Reopen to retry.' : 'Loading...';
  $('#user-comment').replaceChildren(u.comment ? sanitize(u.comment) : u.needsComment ? 'Comment: ' + wait : 'No comment.');
  img.hidden = true;
  status.textContent = u.needsAvatar ? 'Avatar: ' + wait : 'No avatar.';
  const bytes = u.texture;
  if (!bytes?.length) return;
  status.textContent = 'Avatar unavailable.';
  if (bytes.length > 1024 * 1024) return;
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  const type = head.startsWith('\x89PNG') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpeg'
    : head.startsWith('GIF8') ? 'gif' : head.startsWith('RIFF') && head.endsWith('WEBP') ? 'webp'
    : head.startsWith('BM') ? 'bmp' : null;
  if (!type) return;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  img.onload = () => {
    if (dialogUser === u && u.texture === bytes) { img.hidden = false; status.textContent = ''; }
  };
  img.src = 'data:image/' + type + ';base64,' + btoa(binary);
}
$('#pop-profile').onclick = () => showUser(false);
$('#pop-message').onclick = () => showUser(true);
$('#private-form').onsubmit = (e) => {
  e.preventDefault();
  const u = dialogUser;
  if (!u || users.get(u.session) !== u || u.session === me || $('#private-form').hidden) return;
  if (sendChat($('#private-text'), u)) closeUserDialog();
};

// ---------- chat ----------
$('#chatform').addEventListener('submit', (e) => {
  e.preventDefault();
  sendChat($('#chat'));
});
function sendChat(input, recipient = null) {
  if (recipient && !policy.privateMessages) return;
  const text = input.value.trim();
  if (!text || !online || !synced || !policy.text || ws?.readyState !== 1) return;
  const html = policy.links ? linkify(text) : escapeHtml(text);
  if (html.length > msgLimit) {
    if (recipient) $('#private-error').textContent = 'Message too long.';
    else err('Message too long.');
    return;
  }
  const u = users.get(me);
  const target = recipient ? { session: [recipient.session] } : { channel_id: [u ? u.channel : 0] };
  send('TextMessage', { ...target, message: html });
  const wrap = document.createElement('span');
  const who = document.createElement('span'); who.className = 'who'; who.textContent = recipient ? 'You to ' + recipient.name + ' (private): ' : (u ? u.name : 'You') + ': ';
  wrap.append(who, chatMarkup(sanitize(html)));
  pendingEcho.push({ wrap, text, private: !!recipient });
  input.value = '';
  return true;
}

// ---------- UI state ----------
function updateUi() {
  const ok = online && synced;
  if (ok && silk.checked && users.has(me)) markTalking(users.get(me));
  for (const el of document.querySelectorAll('[data-needs="online"]')) el.disabled = !ok;
  $('#tb-mute').classList.toggle('on', ok && selfMute);
  $('#tb-mute').textContent = selfMute && ok ? 'Unmute' : 'Mute';
  $('#tb-deaf').classList.toggle('on', ok && selfDeaf);
  $('#tb-deaf').textContent = selfDeaf && ok ? 'Undeafen' : 'Deafen';
  document.querySelector('[data-chk="mute"]').classList.toggle('on', ok && selfMute);
  document.querySelector('[data-chk="deaf"]').classList.toggle('on', ok && selfDeaf);
  $('#tb-ptt').hidden = settings.mode !== 'ptt';
  $('#tb-ptt').disabled = !ok || !micOk;
  const u = users.get(me);
  const chan = u ? channels.get(u.channel) : null;
  $('#tb-join').disabled = !(ok && selected?.kind === 'chan' && (!u || u.channel !== selected.id));
  $('#tb-listen').hidden = !(ok && selected?.kind === 'user' && users.has(selected.id));
  if (!pop.hidden && popKind === 'self') updateSelfButtons();
  const chat = $('#chat');
  chat.disabled = !ok || !policy.text;
  $('#pop-message').hidden = popKind !== 'user' || !policy.privateMessages;
  $('#sp-private').closest('label').hidden = online && !policy.privateMessages;
  $('#pop-message').disabled = $('#private-send').disabled = chat.disabled;
  if (dialogUser && !$('#private-form').hidden) $('#private-error').textContent = policy.text ? '' : 'Text chat is disabled.';
  chat.placeholder = !ok ? 'Not connected'
    : !policy.text ? 'Text chat is turned off for web users'
    : `Type message to channel '${chan ? chan.name : ''}' here`;
  for (const id of ['#tb-meter-thr', '#set-meter-thr']) $(id).style.left = ((settings.thr + 70) / 60 * 100) + '%';
  $('#tb-meter-thr').hidden = settings.mode !== 'vad';
  $('#set-meter-thr').hidden = settings.mode !== 'vad';
  if (!ok) for (const id of ['#tb-meter-bar', '#set-meter-bar']) $(id).style.width = '0';
}
function setStatus(text) { $('#connect-msg').textContent = text; }

// ---------- dialogs ----------
function showDialog(sel) { $(sel).hidden = false; const f = $(sel).querySelector('input,button'); f?.focus(); }
function hideDialog(sel) { $(sel).hidden = true; }
function showConnect(msg) {
  $('#btn-connect').disabled = false;
  setStatus(msg || '');
  showDialog('#dlg-connect');
  $('#nick').select();
}

$('#nick').value = store.get('nick', '');
if (!support.decode) {
  const w = $('#voice-warn');
  w.hidden = false;
  w.textContent = 'This browser can’t play Mumble voice (it needs WebCodecs audio). You can still chat. Chrome, Edge or Firefox work best.';
}

$('#connectform').addEventListener('submit', (e) => {
  e.preventDefault();
  const nick = $('#nick').value.trim();
  if (!NAME_RE.test(nick)) { setStatus('That nickname has characters the server won’t accept. No spaces.'); return; }
  store.set('nick', nick);
  // create/resume the AudioContext inside the click so autoplay rules allow it
  if (!ctx && typeof AudioContext !== 'undefined') {
    try { ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); }
    catch { try { ctx = new AudioContext({ latencyHint: 'interactive' }); } catch { ctx = null; } }
  }
  ctx?.resume().catch(() => {});
  selfMute = false; selfDeaf = false; seq = 0;
  $('#btn-connect').disabled = true;
  connect(nick);
});

// menus
for (const m of document.querySelectorAll('.menu')) {
  m.querySelector('.menu-title').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = m.classList.contains('open');
    for (const o of document.querySelectorAll('.menu.open')) o.classList.remove('open');
    if (!open) m.classList.add('open');
  });
  m.addEventListener('mouseenter', () => { if (document.querySelector('.menu.open') && !m.classList.contains('open')) { for (const o of document.querySelectorAll('.menu.open')) o.classList.remove('open'); m.classList.add('open'); } });
}
document.addEventListener('click', () => { for (const o of document.querySelectorAll('.menu.open')) o.classList.remove('open'); });

const ACTIONS = {
  connect: () => showConnect(),
  disconnect: () => { disconnect(); },
  mute: toggleMute,
  deaf: toggleDeaf,
  join: () => { if (selected?.kind === 'chan') joinChannel(selected.id); },
  listen: () => { setTimeout(openForSelected, 0); },
  settings: () => { showDialog('#dlg-settings'); refreshSliderOutputs(); },
  'close-settings': () => hideDialog('#dlg-settings'),
  about: () => showDialog('#dlg-about'),
  'close-about': () => hideDialog('#dlg-about'),
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b && !b.disabled && ACTIONS[b.dataset.act]) ACTIONS[b.dataset.act]();
});
for (const sel of ['#dlg-settings', '#dlg-about']) $(sel).addEventListener('click', (e) => { if (e.target === $(sel)) hideDialog(sel); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideDialog('#dlg-settings'); hideDialog('#dlg-about'); }
});

// settings controls
for (const r of document.querySelectorAll('input[name=mode]')) {
  r.checked = r.value === settings.mode;
  r.addEventListener('change', () => { settings.mode = r.value; store.set('mode', r.value); pttHeld = false; updateUi(); });
}
$('#thr').value = settings.thr;
$('#thr').addEventListener('input', () => { settings.thr = Number($('#thr').value); store.set('thr', settings.thr); updateUi(); });
$('#vol').value = settings.vol;
$('#vol').addEventListener('input', () => { settings.vol = Number($('#vol').value); store.set('vol', settings.vol); vout?.setVolume(settings.vol / 100); });

// Notification volume is independent of incoming voice and speech synthesis.
const soundSelect = $('#message-sound'), soundSelf = $('#sound-self'), soundVolume = $('#sound-volume');
const soundNames = SITE.messageSounds || {};
soundSelect.closest('fieldset').hidden = !Object.keys(soundNames).length;
for (const [key, label] of Object.entries(soundNames)) soundSelect.add(new Option(label, key));
soundSelect.value = store.get('messageSound', '');
if (!soundSelect.value) soundSelect.value = '';
soundSelf.checked = store.get('soundSelf', false);
soundVolume.value = store.get('soundVolume', 50);
function updateSound() {
  $('#sound-level').textContent = soundVolume.value + '%';
  sounds.setVolume(Number(soundVolume.value) / 100);
  $('#sound-preview').disabled = !soundSelect.value || !sounds.volume;
  $('#sound-error').hidden = true;
}
function playNotification() {
  if (!soundSelect.value || selfDeaf) return;
  sounds.play(ctx, 'sounds/' + soundSelect.value + '.wav').catch(() => {
    $('#sound-error').textContent = 'Could not play this sound. Try another sound or reload.';
    $('#sound-error').hidden = false;
  });
}
soundSelect.onchange = () => {
  store.set('messageSound', soundSelect.value);
  if (!soundSelect.value) sounds.stop();
  updateSound();
};
soundVolume.oninput = () => { store.set('soundVolume', Number(soundVolume.value)); updateSound(); };
soundSelf.onchange = () => store.set('soundSelf', soundSelf.checked);
$('#sound-preview').onclick = playNotification;
updateSound();

// Preview a picker's sound as soon as it changes: clicking an option, or arrowing through the
// focused dropdown (change fires per step on a closed select; keyup covers browsers that delay it).
function previewOnChange(select, play) {
  let last = select.value;
  const go = () => {
    if (select.value === last) return;
    last = select.value;
    if (select.value) { sounds.stop(); play(select.value); }
  };
  select.addEventListener('change', go);
  select.addEventListener('keyup', (e) => { if (/^(Arrow|Page|Home|End)/.test(e.key)) go(); });
}
previewOnChange(soundSelect, () => {
  if (!ctx && typeof AudioContext !== 'undefined') {
    try { ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); } catch { try { ctx = new AudioContext(); } catch { ctx = null; } }
  }
  ctx?.resume().catch(() => {});
  playNotification();
});


// ---------- settings tabs and slider values ----------
// tabs whose section has nothing to show (e.g. no message sounds configured) are hidden
const setTabs = [...document.querySelectorAll('.set-tabs [role=tab]')].filter((t) => {
  const empty = ![...document.getElementById(t.getAttribute('aria-controls')).querySelectorAll('fieldset')].some((f) => !f.hidden);
  t.hidden = empty;
  return !empty;
});
function selectSetTab(tab, focus) {
  for (const t of setTabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  }
  store.set('settingsTab', tab.id);
  if (focus) tab.focus();
}
for (const t of setTabs) {
  t.addEventListener('click', () => selectSetTab(t));
  t.addEventListener('keydown', (e) => {
    const i = setTabs.indexOf(t);
    const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? setTabs.length - 1 : -2;
    if (j === -2) return;
    e.preventDefault();
    selectSetTab(setTabs[(j + setTabs.length) % setTabs.length], true);
  });
}
selectSetTab(setTabs.find((t) => t.id === store.get('settingsTab', 'tab-voice')) || setTabs[0]);
// value readouts for sliders whose output isn't driven elsewhere (no id)
const sliderOutputs = [...document.querySelectorAll('.settings label.slider output:not([id])')].map((o) => {
  const input = o.parentElement.querySelector('input[type=range]');
  const show = () => { o.textContent = input.value + (o.dataset.unit || ''); };
  input.addEventListener('input', show);
  return show;
});
function refreshSliderOutputs() { for (const show of sliderOutputs) show(); }
refreshSliderOutputs();

// speech settings
for (const [id, key] of [['#sp-on', 'enabled'], ['#sp-chat', 'chat'], ['#sp-self', 'selfOptIn'], ['#sp-pause', 'pauseOnTalk'], ['#sp-events', 'status'], ['#sp-private', 'privateOptIn']]) {
  $(id).checked = !!speaker.prefs[key];
  $(id).addEventListener('change', () => speaker.setPref(key, $(id).checked));
}
$('#sp-vol').value = speaker.prefs.volume;
$('#sp-vol').addEventListener('input', () => speaker.setPref('volume', Number($('#sp-vol').value)));
function fillVoices() {
  const sel = $('#sp-voice');
  sel.textContent = '';
  sel.add(new Option(speaker.xp.has('Sam') ? 'Automatic (Microsoft Sam)' : 'Automatic', 'auto'));
  sel.add(new Option('Device default', ''));
  for (const n of speaker.xp.keys()) sel.add(new Option(`Microsoft ${n} (Windows XP)`, 'builtin:xp-' + n));
  if (speaker.sam) sel.add(new Option('SAM (Software Automatic Mouth)', 'builtin:sam'));
  if (speaker.vox) sel.add(new Option('VOX (VoxTalk)', 'builtin:vox'));
  for (const v of speaker.localVoices()) { const o = document.createElement('option'); o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})`; sel.append(o); }
  sel.value = [...sel.options].some((o) => o.value === speaker.prefs.voice) ? speaker.prefs.voice : 'auto';
  $('#sp-engine').textContent = speaker.engineLabel();
}
speaker.onStatus = () => { $('#sp-engine').textContent = speaker.engineLabel(); };
speaker.onVoices = fillVoices;
fillVoices();
$('#sp-voice').addEventListener('change', () => { speaker.setPref('voice', $('#sp-voice').value); $('#sp-engine').textContent = speaker.engineLabel(); });
$('#sp-test').addEventListener('click', () => speaker.test());
$('#sp-stop').addEventListener('click', () => speaker.cancel());

// push to talk: hold the button, or hold Space outside text fields
const ptt = $('#tb-ptt');
const pttDown = (e) => { if (settings.mode !== 'ptt') return; e.preventDefault(); pttHeld = true; ptt.classList.add('pressed'); };
const pttUp = () => { pttHeld = false; ptt.classList.remove('pressed'); };
ptt.addEventListener('pointerdown', (e) => { ptt.setPointerCapture?.(e.pointerId); pttDown(e); });
ptt.addEventListener('pointerup', pttUp);
ptt.addEventListener('pointercancel', pttUp);
ptt.addEventListener('contextmenu', (e) => e.preventDefault());
const typing = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT'); };
document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.repeat && settings.mode === 'ptt' && online && !typing()) pttDown(e); });
document.addEventListener('keyup', (e) => { if (e.code === 'Space' && settings.mode === 'ptt') pttUp(); });
window.addEventListener('blur', pttUp);
window.addEventListener('beforeunload', () => { if (ws) try { ws.close(1000); } catch {} });

updateUi();
showConnect();
