#!/usr/bin/env node
// Browser Mumble bridge.
//
// Serves the static web client and bridges each browser WebSocket to its own
// TLS connection to Murmur. One WebSocket binary message == one complete Mumble
// TCP frame (2-byte type + 4-byte length + protobuf payload). Voice rides the
// UDPTunnel message type, so nothing needs UDP. Text WebSocket messages are
// small JSON control notices from the bridge itself (queue, policy, blocked...).
//
// Everything a browser sends is parsed and re-encoded from an allowlist before it
// reaches Murmur (see onClientMessage), so Murmur only ever sees canonical
// messages of the few types the web client actually needs.
//
// Per-user addresses: with "perUserAddresses" on, each visitor (IPv4 address or
// IPv6 /64) gets a stable loopback address (127.100.x.y) and the bridge connects
// to Murmur *from* it, so Murmur logs, shows, autobans and bans web users
// individually with its normal tools. `node server/whois.mjs` maps them back.
//
// Settings live in <data>/config.json (see config.example.json) and reload
// automatically when the file changes. Strict link blocking is on by default; the
// slur filters are optional and off.

import http from 'node:http';
import tls from 'node:tls';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { MSG, decode, encode, frame, parseClientVoice, buildVoice } from '../public/proto.js';
import { checkName, checkSlurText, findUrl, htmlToText, escapeHtml, loadLists, privateMessageBlocked } from './filters.mjs';
import { RangeSet, normIp, subjectKey } from './iprange.mjs';
import { scanAssets, serveAssets } from './static-assets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------- command line (deployment plumbing only; behaviour is in config.json) ----------
const cli = { host: '127.0.0.1', port: 8796, static: path.join(ROOT, 'public'), data: path.join(ROOT, 'data'), trustProxy: false, murmur: null };
{
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    const k = a[i], v = () => a[++i];
    if (k === '--host') cli.host = v();
    else if (k === '--port') cli.port = Number(v());
    else if (k === '--static') cli.static = path.resolve(v());
    else if (k === '--data') cli.data = path.resolve(v());
    else if (k === '--murmur') cli.murmur = v();
    else if (k === '--trust-proxy') cli.trustProxy = true;
    else { console.error(`unknown option ${k}`); process.exit(2); }
  }
}
fs.mkdirSync(cli.data, { recursive: true });
const GEO_DIR = path.join(cli.data, 'geo');
const CONFIG_FILE = path.join(cli.data, 'config.json');
const IPMAP_FILE = path.join(cli.data, 'ipmap.json');
const JOIN_LOG = path.join(cli.data, 'joins.log');
const MOD_LOG = path.join(cli.data, 'moderation.log');

// Everything user-controlled goes through q() before it reaches a log line, so
// names can't inject newlines or terminal escape sequences into the logs.
const q = (v) => JSON.stringify(String(v ?? ''));
const log = (...m) => console.log(new Date().toISOString(), ...m);

// ---------- config ----------
const DEFAULTS = {
  murmur: '127.0.0.1:64738',
  murmurCertSha256: '',           // optional pin, e.g. "AB:CD:..." (see README)
  perUserAddresses: false,
  allowTextMessages: true,
  allowPrivateMessages: true,
  filters: { nicknameSlurs: false, nicknameLinks: true, messageLinks: true, messageSlurs: false },   // strict link blocking on by default
  logJoins: true,
  logBlocked: true,
  bannedIps: [],                  // real IPs / CIDR ranges, IPv4 and IPv6
  blockedCountries: [],           // ISO codes, e.g. ["CN"]; uses data/geo range lists (+ proxy country header)
  geoAutoUpdate: true,            // refresh data/geo lists weekly from ipdeny.com
  clientIpHeader: 'cf-connecting-ip', // with --trust-proxy: cf-connecting-ip | x-real-ip | x-forwarded-for (rightmost)
  countryHeader: 'cf-ipcountry',  // with --trust-proxy; '' to ignore
  origins: ['http://127.0.0.1:8796', 'http://localhost:8796'],
  maxSessions: 100,
  maxSessionsPerIp: 3,
  connectWindowSec: 120,
  connectsPerWindow: null,        // null = 7 when sharing one address, 40 with perUserAddresses
  connectsPerIpPerWindow: 8,      // Murmur autobans an address at 10 connects / 120 s
  newAddressesPerHour: 300,       // cap on new per-user addresses (anti address-flooding)
  textBurst: 5, textPerSec: 1,    // per-session chat rate (Murmur's own default is 5/1)
  voicePacketsPerSec: 120,
  // Public channel/user list at /status.json for website widgets (off unless a source is set).
  // "gtmurmur:<host>:<port>" reads a modern-gtmurmur JSON service, which already applies its
  // own public-channel and show-users privacy settings and never includes IPs.
  statusSource: '',
  statusOrigins: [],              // websites allowed to read it cross-origin, e.g. ["https://example.com"]
};
let cfg = null;
let geoSet = new RangeSet().finish();

function loadConfig(first) {
  let user = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    else if (first) fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULTS, null, 2) + '\n');
  } catch (e) { log(`config.json not loaded (${e.message}); keeping previous settings`); if (cfg) return; }
  const next = { ...structuredClone(DEFAULTS), ...user, filters: { ...DEFAULTS.filters, ...(user.filters || {}) } };
  if (cli.murmur) next.murmur = cli.murmur;
  if (next.connectsPerWindow == null) next.connectsPerWindow = next.perUserAddresses ? 40 : 7;
  next._bans = new RangeSet();
  for (const b of next.bannedIps || []) if (!next._bans.add(String(b))) log(`ignoring bad bannedIps entry ${q(b)}`);
  next._bans.finish();
  next._origins = new Set(next.origins);
  next._countries = new Set((next.blockedCountries || []).map((c) => String(c).toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)));
  next._pin = String(next.murmurCertSha256 || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  cfg = next;
  const lists = loadLists();
  loadGeo();
  scanAssets(cli.static).then((n) => { if (first) log(`serving ${n} client files from ${cli.static}`); }).catch((e) => log(`static scan failed: ${e.message}`));
  const on = Object.entries(cfg.filters).filter(([, v]) => v).map(([k]) => k);
  log(`config: murmur ${cfg.murmur}${cfg._pin ? ' (pinned)' : ''}, perUserAddresses=${cfg.perUserAddresses}, text=${cfg.allowTextMessages}, ` +
      `filters=[${on.join(', ') || 'none'}], bannedIps=${cfg._bans.count}, countries=[${[...cfg._countries].join(',')}], lists=${lists.slurs}/${lists.allow}`);
  if (!first) for (const s of sessions) sendPolicy(s);
}

// ---------- country range lists (data/geo/<cc>.zone, <cc>-v6.zone) ----------
function loadGeo() {
  const set = new RangeSet();
  const missing = [];
  for (const cc of cfg._countries) {
    let got = 0;
    for (const f of [`${cc.toLowerCase()}.zone`, `${cc.toLowerCase()}-v6.zone`]) {
      try { got += set.addLines(fs.readFileSync(path.join(GEO_DIR, f), 'utf8')); } catch {}
    }
    if (!got) missing.push(cc);
  }
  geoSet = set.finish();
  if (cfg._countries.size) log(`geo: ${geoSet.v4.length} IPv4 + ${geoSet.v6.length} IPv6 ranges for [${[...cfg._countries].join(',')}]${missing.length ? `; no lists yet for ${missing.join(',')}` : ''}`);
  if (cfg.geoAutoUpdate && (missing.length || geoStale())) updateGeo().catch((e) => log(`geo update failed: ${e.message}`));
}
function geoStale() {
  for (const cc of cfg._countries) {
    try { if (Date.now() - fs.statSync(path.join(GEO_DIR, `${cc.toLowerCase()}.zone`)).mtimeMs > 7 * 864e5) return true; } catch { return true; }
  }
  return false;
}
let geoUpdating = false;
async function updateGeo() {
  if (geoUpdating || !cfg._countries.size) return;
  geoUpdating = true;
  try {
    fs.mkdirSync(GEO_DIR, { recursive: true });
    for (const cc of cfg._countries) {
      const c = cc.toLowerCase();
      for (const [url, file] of [
        [`https://www.ipdeny.com/ipblocks/data/aggregated/${c}-aggregated.zone`, `${c}.zone`],
        [`https://www.ipdeny.com/ipv6/ipaddresses/aggregated/${c}-aggregated.zone`, `${c}-v6.zone`],
      ]) {
        const res = await fetch(url, { headers: { 'User-Agent': 'mumble-web-bridge geo list updater' }, signal: AbortSignal.timeout(30000) });
        if (!res.ok) { log(`geo: ${url} -> HTTP ${res.status}`); continue; }
        const text = await res.text();
        if (text.length > 20e6) { log(`geo: ${url} too large, skipped`); continue; }
        // keep only lines that parse as CIDR; refuse suspiciously empty lists
        const check = new RangeSet(); const n = check.addLines(text);
        if (n < 1) { log(`geo: ${url} had no ranges, keeping old list`); continue; }
        const tmp = path.join(GEO_DIR, file + '.tmp');
        fs.writeFileSync(tmp, text.split(/\r?\n/).filter((l) => new RangeSet().add(l.trim())).join('\n') + '\n');
        fs.renameSync(tmp, path.join(GEO_DIR, file));
        log(`geo: ${file} updated (${n} ranges)`);
      }
    }
  } finally { geoUpdating = false; }
  loadGeoQuiet();
}
function loadGeoQuiet() { const auto = cfg.geoAutoUpdate; cfg.geoAutoUpdate = false; loadGeo(); cfg.geoAutoUpdate = auto; }
setInterval(() => { if (cfg.geoAutoUpdate && geoStale()) updateGeo().catch((e) => log(`geo update failed: ${e.message}`)); }, 6 * 3600e3).unref();

let reloadTimer = null;
fs.watchFile(CONFIG_FILE, { interval: 3000 }, () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => loadConfig(false), 300); });

// ---------- per-user Murmur-side addresses ----------
let ipmap = { next: 1, map: {} };
try { const j = JSON.parse(fs.readFileSync(IPMAP_FILE, 'utf8')); if (j && typeof j.map === 'object') ipmap = { next: Number(j.next) || 1, map: Object.assign(Object.create(null), j.map) }; } catch {}
if (Object.getPrototypeOf(ipmap.map) !== null) ipmap.map = Object.assign(Object.create(null), ipmap.map);
// migrate older entries keyed by a full IPv6 address to their /64 key (first mapping wins)
for (const [k, a] of Object.entries(ipmap.map)) {
  const sk = subjectKey(k);
  if (sk !== k) { if (!ipmap.map[sk]) ipmap.map[sk] = a; delete ipmap.map[k]; }
}
const newAddrTimes = [];
function mappedAddress(key) {
  let a = ipmap.map[key];
  if (a) return a;
  const now = Date.now();
  while (newAddrTimes.length && newAddrTimes[0] < now - 3600e3) newAddrTimes.shift();
  if (newAddrTimes.length >= cfg.newAddressesPerHour) throw new Error('new address rate limit');
  for (;;) {
    const n = (100 << 16) + ipmap.next++;
    if (n >= (256 << 16)) throw new Error('ip map full');
    const o2 = (n >> 16) & 255, o3 = (n >> 8) & 255, o4 = n & 255;
    if (o4 === 0 || o4 === 255) continue;
    a = `127.${o2}.${o3}.${o4}`;
    break;
  }
  newAddrTimes.push(now);
  ipmap.map[key] = a;
  const tmp = IPMAP_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(ipmap, null, 1));
  fs.renameSync(tmp, IPMAP_FILE);
  return a;
}

function appendJsonl(file, obj) {
  fs.appendFile(file, JSON.stringify({ t: new Date().toISOString(), ...obj }) + '\n', () => {});
}

// ---------- session bookkeeping ----------
const sessions = new Set();          // active (bridged) sessions
const queue = [];                    // sessions waiting for a connect slot
const perKey = new Map();            // subject key -> count of sessions (active + queued)
const connectTimes = [];             // timestamps of recent Murmur connects (all users)
const keyConnectTimes = new Map();   // subject key -> timestamps
let nextId = 1;

const LOOPBACK = new Set(['127.0.0.1', '::1']);
function clientInfo(req) {
  const remote = normIp(req.socket.remoteAddress || '');
  let ip = remote, country = '';
  if (cli.trustProxy && LOOPBACK.has(remote)) {
    const h = String(cfg.clientIpHeader || '').toLowerCase();
    const raw = req.headers[h];
    if (typeof raw === 'string') {
      // x-forwarded-for: take the entry the trusted proxy appended (rightmost); others are client-supplied
      const cand = normIp(h === 'x-forwarded-for' ? raw.split(',').pop() : raw);
      if (net.isIP(cand)) ip = cand;
    }
    const ch = String(cfg.countryHeader || '').toLowerCase();
    const c = ch ? req.headers[ch] : '';
    if (typeof c === 'string' && /^[A-Za-z]{2}$/.test(c.trim())) country = c.trim().toUpperCase();
  }
  return { ip, key: subjectKey(ip), country };
}

function pruneTimes(arr, now) {
  const cutoff = now - cfg.connectWindowSec * 1000;
  while (arr.length && arr[0] < cutoff) arr.shift();
}

function sendCtl(s, obj) { if (s.ws.readyState === 1) s.ws.send(JSON.stringify(obj)); }
function sendPolicy(s) { sendCtl(s, { t: 'policy', text: !!cfg.allowTextMessages, privateMessages: cfg.allowPrivateMessages === true, links: !cfg.filters.messageLinks }); }

function release(s) {
  if (s.released) return;
  s.released = true;
  sessions.delete(s);
  const qi = queue.indexOf(s);
  if (qi >= 0) queue.splice(qi, 1);
  const n = (perKey.get(s.key) || 1) - 1;
  if (n <= 0) perKey.delete(s.key); else perKey.set(s.key, n);
  notifyQueue();
}

let drainTimer = null;
function drainQueue() {
  drainTimer = null;
  const now = Date.now();
  pruneTimes(connectTimes, now);
  while (queue.length && connectTimes.length < cfg.connectsPerWindow && sessions.size < cfg.maxSessions) {
    const s = queue.shift();
    if (s.released || s.ws.readyState !== 1) continue;
    connectTimes.push(now);
    startBridge(s);
  }
  if (queue.length) {
    notifyQueue();
    const wait = connectTimes.length ? connectTimes[0] + cfg.connectWindowSec * 1000 - now + 50 : 1000;
    drainTimer = setTimeout(drainQueue, Math.max(250, wait));
  }
}
function scheduleDrain() { if (!drainTimer) drainTimer = setTimeout(drainQueue, 0); }

function notifyQueue() {
  const now = Date.now();
  pruneTimes(connectTimes, now);
  queue.forEach((s, i) => {
    const slot = Math.floor(i / cfg.connectsPerWindow);
    const first = connectTimes.length ? connectTimes[0] + cfg.connectWindowSec * 1000 - now : 0;
    const eta = Math.max(1, Math.round((first + slot * cfg.connectWindowSec * 1000) / 1000));
    sendCtl(s, { t: 'queue', pos: i + 1, eta });
  });
}

// ---------- the bridge itself ----------
const MAX_FRAME_FROM_SERVER = 8 * 1024 * 1024;
const MAX_FRAME_FROM_CLIENT = 256 * 1024;

function startBridge(s) {
  sessions.add(s);
  sendCtl(s, { t: 'connecting' });
  const i = cfg.murmur.lastIndexOf(':');
  const host = cfg.murmur.slice(0, i).replace(/^\[|\]$/g, ''), port = Number(cfg.murmur.slice(i + 1)) || 64738;
  // Murmur's certificate is normally self-signed; pin it with murmurCertSha256 when Murmur isn't on loopback.
  const opts = { host, port, rejectUnauthorized: false };
  if (cfg.perUserAddresses) {
    try { s.as = mappedAddress(s.key); opts.localAddress = s.as; }
    catch (e) {
      log(`#${s.id} no per-user address (${e.message}) ip=${s.ip}`);
      sendCtl(s, { t: 'closed', reason: 'busy' });
      try { s.ws.close(1013, 'Busy'); } catch {}
      return release(s);
    }
  }
  const sock = tls.connect(opts);
  s.sock = sock;
  sock.setNoDelay(true);
  let buf = Buffer.alloc(0);

  sock.on('secureConnect', () => {
    if (cfg._pin) {
      const fp = String(sock.getPeerCertificate()?.fingerprint256 || '').replace(/:/g, '');
      if (fp !== cfg._pin) { log(`#${s.id} Murmur certificate fingerprint mismatch; closing`); sock.destroy(); return; }
    }
    log(`#${s.id} bridged ip=${s.ip}${s.as ? ' as=' + s.as : ''}${s.country ? ' cc=' + s.country : ''} (active ${sessions.size}, queued ${queue.length})`);
    sendPolicy(s);
    sendCtl(s, { t: 'open' });
  });
  sock.on('data', (chunk) => {
    s.gotData = true;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 6) {
      const len = buf.readUInt32BE(2);
      if (len > MAX_FRAME_FROM_SERVER) { sock.destroy(); return; }
      if (buf.length < 6 + len) break;
      const fr = buf.subarray(0, 6 + len);
      buf = buf.subarray(6 + len);
      if (s.ws.readyState !== 1) continue;
      const type = fr.readUInt16BE(0);
      if (type === MSG.UDPTunnel && s.ws.bufferedAmount > 512 * 1024) continue;   // drop voice, not latency
      if (s.ws.bufferedAmount > 16 * 1024 * 1024) { sock.destroy(); return; }       // browser not reading at all
      if (type === MSG.TextMessage && cfg.allowPrivateMessages !== true) {
        try {
          if (privateMessageBlocked(decode('TextMessage', fr.subarray(6)), true)) continue;
        } catch { continue; }
      }
      s.ws.send(Buffer.from(fr), { binary: true });
    }
  });
  const onEnd = (why) => {
    if (s.closedServer) return;
    s.closedServer = true;
    const reason = !s.gotData && why !== 'ECONNREFUSED' ? 'refused' : why;   // Murmur drops banned addresses silently
    log(`#${s.id} murmur side closed (${reason})${s.name !== null ? ' name=' + q(s.name) : ''}`);
    sendCtl(s, { t: 'closed', reason });
    try { s.ws.close(1000, 'server closed'); } catch {}
    release(s);
  };
  sock.on('error', (e) => onEnd(e.code || 'error'));
  sock.on('close', () => onEnd('closed'));
}

function toServer(s, type, payload) {
  if (s.sock && !s.sock.destroyed) s.sock.write(Buffer.from(frame(type, payload)));
}

function block(s, kind, reason, detail) {
  sendCtl(s, { t: 'blocked', reason, msg: kind !== 'nickname' });
  if (cfg.logBlocked) appendJsonl(MOD_LOG, { kind, ip: s.ip, as: s.as, name: s.name, ...detail });
  log(`#${s.id} blocked ${kind} ip=${s.ip}${s.name !== null ? ' name=' + q(s.name) : ''}`);
}

function rejectName(s, reason, detail) {
  block(s, 'nickname', reason, detail);
  if (s.ws.readyState === 1) s.ws.send(Buffer.from(frame(MSG.Reject, encode('Reject', { type: 2, reason }))), { binary: true });
  setTimeout(() => { try { s.sock?.end(); } catch {} try { s.ws.close(1000); } catch {} }, 200);
}

const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const ids = (v, n = 32) => (Array.isArray(v) ? v.filter(Number.isSafeInteger).slice(0, n) : undefined);
function bucket(s, key, burst, perSec) {
  const now = Date.now();
  const b = s[key] || (s[key] = { tokens: burst, at: now });
  b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * perSec);
  b.at = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

// Every message from a browser is decoded and re-encoded from an allowlist of
// types and fields; anything else (channel edits, kicks, bans, ACLs, plugin data,
// whispers, UDP crypto...) is dropped. Murmur never sees raw browser bytes.
function onClientMessage(s, data, isBinary) {
  if (!isBinary || !s.sock || s.sock.destroyed) return;
  const b = Buffer.isBuffer(data) ? data : Buffer.concat(data);
  if (b.length < 6) return;
  const type = b.readUInt16BE(0);
  const len = b.readUInt32BE(2);
  if (len !== b.length - 6) { s.ws.close(1008, 'bad frame'); return; }
  const payload = new Uint8Array(b.buffer, b.byteOffset + 6, len);
  let m;
  const dec = (name) => { try { m = decode(name, payload); return true; } catch { return false; } };

  switch (type) {
    case MSG.UDPTunnel: {
      if (!s.authed || s.sock.writableLength > 256 * 1024) return;
      if (!bucket(s, '_voice', cfg.voicePacketsPerSec, cfg.voicePacketsPerSec)) return;
      const v = parseClientVoice(payload);
      if (v) toServer(s, type, buildVoice(v.sequence, v.data, v.terminator, 0));
      return;
    }
    case MSG.Version:
      if (s.sentVersion || !dec('Version')) return;
      s.sentVersion = true;
      return toServer(s, type, encode('Version', {
        version_v1: Number.isSafeInteger(m.version_v1) ? m.version_v1 : 0x10400,
        release: str(m.release, 64), os: str(m.os, 32), os_version: str(m.os_version, 128),
      }));
    case MSG.Ping:
      if (!bucket(s, '_ping', 5, 1) || !dec('Ping')) return;
      return toServer(s, type, encode('Ping', { timestamp: Number.isSafeInteger(m.timestamp) ? m.timestamp : 0 }));
    case MSG.Authenticate: {
      if (s.authed || s.authTried || !dec('Authenticate')) return;
      s.authTried = true;
      const name = String(m.username || '').slice(0, 128);
      s.name = name;
      if (cfg.filters.nicknameSlurs) {
        const r = checkName(name);
        if (r.hit) return rejectName(s, "That nickname isn't allowed here. Please pick another.", { rule: 'slur', match: r.term, text: name });
      }
      if (cfg.filters.nicknameLinks) {
        const r = findUrl(name);
        if (r.hit) return rejectName(s, "Nicknames can't contain links or web addresses.", { rule: 'link', match: r.match, text: name });
      }
      s.authed = true;
      if (cfg.logJoins) appendJsonl(JOIN_LOG, { ip: s.ip, as: s.as, cc: s.country || undefined, name, ua: s.ua });
      log(`#${s.id} join name=${q(name)} ip=${s.ip}${s.as ? ' as=' + s.as : ''}`);
      return toServer(s, type, encode('Authenticate', {
        username: name, password: str(m.password, 128),
        tokens: Array.isArray(m.tokens) ? m.tokens.slice(0, 16).map((t) => String(t).slice(0, 64)) : undefined,
        opus: true, client_type: 0,
      }));
    }
  }
  if (!s.authed) return;

  switch (type) {
    case MSG.UserState: {
      if (!bucket(s, '_state', 10, 2) || !dec('UserState')) return;
      const out = {};
      for (const k of ['session', 'channel_id']) if (Number.isSafeInteger(m[k])) out[k] = m[k];
      for (const k of ['self_mute', 'self_deaf']) if (typeof m[k] === 'boolean') out[k] = m[k];
      if (Object.keys(out).length) toServer(s, type, encode('UserState', out));
      return;
    }
    case MSG.TextMessage: {
      if (!cfg.allowTextMessages) return block(s, 'text-disabled', 'Text chat is turned off for web users.', {});
      if (!bucket(s, '_text', cfg.textBurst, cfg.textPerSec)) return sendCtl(s, { t: 'blocked', reason: "You're sending messages too fast.", msg: true });
      if (!dec('TextMessage')) return;
      if (cfg.allowPrivateMessages !== true && privateMessageBlocked(m)) {
        return block(s, 'private-disabled', 'Private messages are disabled on this web client.', {});
      }
      const text = htmlToText(String(m.message || '').slice(0, 20000)).slice(0, 5000);
      if (!text) return sendCtl(s, { t: 'blocked', reason: 'Empty message.', msg: true });
      if (cfg.filters.messageLinks) {
        const r = findUrl(text);
        if (r.hit) return block(s, 'message', "Links aren't allowed from the web client, so your message wasn't sent.", { rule: 'link', match: r.match, text });
      }
      if (cfg.filters.messageSlurs) {
        const r = checkSlurText(text);
        if (r.hit) return block(s, 'message', 'That message was blocked by the chat filter.', { rule: 'slur', match: r.term, text });
      }
      // forward as escaped plain text only: no HTML or images from browser users
      let html = escapeHtml(text);
      if (!cfg.filters.messageLinks) html = html.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"'&]/gi, (u) => `<a href="${u}">${u}</a>`);
      toServer(s, type, encode('TextMessage', { session: ids(m.session), channel_id: ids(m.channel_id), tree_id: ids(m.tree_id), message: html }));
      return sendCtl(s, { t: 'sent' });
    }
    case MSG.PermissionQuery:
      if (!bucket(s, '_misc', 20, 5) || !dec('PermissionQuery') || !Number.isSafeInteger(m.channel_id)) return;
      return toServer(s, type, encode('PermissionQuery', { channel_id: m.channel_id }));
    case MSG.RequestBlob:
      if (!bucket(s, '_misc', 20, 5) || !dec('RequestBlob')) return;
      return toServer(s, type, encode('RequestBlob', { session_texture: ids(m.session_texture), session_comment: ids(m.session_comment), channel_description: ids(m.channel_description) }));
    case MSG.UserStats:
      if (!bucket(s, '_misc', 20, 5) || !dec('UserStats') || !Number.isSafeInteger(m.session)) return;
      return toServer(s, type, encode('UserStats', { session: m.session, stats_only: m.stats_only === true }));
  }
  // anything else is dropped
}

// ---------- public status (/status.json) ----------
const status = { at: 0, body: null, pending: null };
function readGtMurmur(host, port) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const chunks = []; let size = 0;
    s.setTimeout(3000, () => s.destroy(new Error('timeout')));
    s.on('connect', () => s.write('json'));
    s.on('data', (d) => { size += d.length; if (size > 2e6) s.destroy(new Error('too large')); else chunks.push(d); });
    s.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    s.on('error', reject);
  });
}
// Reduce to what a widget needs: channel tree with user names and mute/deafen flags.
function publicStatus(doc) {
  const channels = [];
  let total = 0;
  const walk = (c, depth) => {
    if (!c || typeof c !== 'object' || depth > 32) return;
    const users = (Array.isArray(c.users) ? c.users : []).map((u) => ({
      name: String(u.name ?? '').slice(0, 64),
      muted: !!(u.mute || u.selfMute || u.suppress), deafened: !!(u.deaf || u.selfDeaf),
    })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    total += users.length;
    channels.push({ id: Number(c.id), parent: Number(c.parent), name: String(c.name ?? '').slice(0, 64), users });
    for (const k of Array.isArray(c.channels) ? c.channels : []) walk(k, depth + 1);
  };
  walk(doc.root, 0);
  return { online: true, name: String(doc.name ?? '').slice(0, 100), users: total, maxUsers: Number(doc.x_gtmurmur_max_users) || null, channels, updated: new Date().toISOString() };
}
async function getStatus() {
  if (status.body && Date.now() - status.at < 10000) return status.body;
  if (!status.pending) {
    const m = /^gtmurmur:(.+):(\d+)$/.exec(String(cfg.statusSource || ''));
    status.pending = (m ? readGtMurmur(m[1].replace(/^\[|\]$/g, ''), Number(m[2])).then(publicStatus) : Promise.reject(new Error('unsupported statusSource')))
      .catch((e) => { log(`status source error ${q(e.message)}`); return { online: false, updated: new Date().toISOString() }; })
      .then((body) => { status.body = JSON.stringify(body); status.at = Date.now(); status.pending = null; return status.body; });
  }
  return status.pending;
}
async function serveStatus(req, res) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=10', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin' };
  const origin = req.headers.origin;
  if (origin && (cfg.statusOrigins || []).includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
  const body = await getStatus();
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

// ---------- servers ----------
const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    pruneTimes(connectTimes, Date.now());
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(JSON.stringify({ ok: true, active: sessions.size, queued: queue.length, recentConnects: connectTimes.length }));
  }
  if (cfg.statusSource && String(req.url || '').split('?', 1)[0] === '/status.json') return void serveStatus(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch {} });
  void serveAssets(req, res);
});
server.headersTimeout = 15000;
server.requestTimeout = 30000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 64;

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_FROM_CLIENT, perMessageDeflate: false });

server.on('upgrade', (req, socket, head) => {
  const reject = (code, msg) => { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
  let pathname = '';
  try { pathname = new URL(req.url, 'http://x').pathname; } catch {}
  if (pathname !== '/ws') return reject(404, 'Not Found');
  const origin = req.headers.origin;
  if (origin && !cfg._origins.has(origin)) return reject(403, 'Forbidden');
  const { ip, key, country } = clientInfo(req);
  if (cfg._bans.has(ip)) { log(`refused banned ip=${ip}`); return reject(403, 'Forbidden'); }
  if (cfg._countries.size && (geoSet.has(ip) || (country && cfg._countries.has(country)))) {
    log(`refused geo-blocked ip=${ip}${country ? ' cc=' + country : ''}`);
    return reject(403, 'Forbidden');
  }
  if ((perKey.get(key) || 0) >= cfg.maxSessionsPerIp) return reject(429, 'Too Many Requests');
  if (sessions.size + queue.length >= cfg.maxSessions + 50) return reject(503, 'Busy');
  if (cfg.perUserAddresses) {
    const now = Date.now();
    const arr = keyConnectTimes.get(key) || [];
    pruneTimes(arr, now);
    if (arr.length >= cfg.connectsPerIpPerWindow) return reject(429, 'Too Many Requests');
    arr.push(now); keyConnectTimes.set(key, arr);
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const s = { id: nextId++, ws, ip, key, country, as: null, name: null, ua: String(req.headers['user-agent'] || '').slice(0, 160),
      sock: null, authed: false, authTried: false, sentVersion: false, gotData: false, released: false, closedServer: false };
    perKey.set(key, (perKey.get(key) || 0) + 1);
    ws.on('message', (data, isBinary) => {
      try { onClientMessage(s, data, isBinary); }
      catch (e) { log(`#${s.id} message handler error ${q(e && e.message)}`); try { ws.close(1011); } catch {} }
    });
    ws.on('close', () => { if (s.sock && !s.sock.destroyed) s.sock.end(); release(s); });
    ws.on('error', () => {});
    queue.push(s);
    scheduleDrain();
  });
});
setInterval(() => { const now = Date.now(); for (const [k, arr] of keyConnectTimes) { pruneTimes(arr, now); if (!arr.length) keyConnectTimes.delete(k); } }, 60000).unref();

loadConfig(true);
server.listen(cli.port, cli.host, () => {
  log(`mumble-web bridge on http://${cli.host}:${cli.port} (data ${cli.data}, trustProxy=${cli.trustProxy})`);
});

process.on('uncaughtException', (e) => { log(`uncaught ${q(e && e.stack)}`); process.exit(1); });   // pm2 restarts us
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log('shutting down'); process.exit(0); });
