import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { readFile, mkdtemp, writeFile, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanAssets, serveAssets } from '../server/static-assets.mjs';
import { MessageSounds, Speaker, localVoice, maySpeak, speakerGain, speechText } from '../public/listening.js';
import { RangeSet, subjectKey, parseCidr } from '../server/iprange.mjs';
import { parseClientVoice, buildVoice, encode, decode, MSG_NAME } from '../public/proto.js';
import { findUrl, checkName, htmlToText, privateMessageBlocked } from '../server/filters.mjs';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));

async function serve(root, t) {
  await scanAssets(root);
  const server = http.createServer((req, res) => serveAssets(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port + '/';
}

test('static: every client file served byte-exact with security headers', async (t) => {
  const url = await serve(PUBLIC, t);
  for (const name of ['index.html', 'app.js', 'proto.js', 'style.css', 'underwater.js', 'listening.js', 'config.js', 'icons/mumble.svg']) {
    const r = await fetch(url + name);
    assert.equal(r.status, 200, name);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), await readFile(path.join(PUBLIC, name)));
  }
  assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  for (const bad of ['unlisted.txt', '../package.json', '..%2fpackage.json', '%2e%2e/server/bridge.mjs', 'icons/../../package.json', '.git/config', 'ICONS/mumble.png', 'index.html%00.png'])
    assert.equal((await fetch(url + bad)).status, 404, bad);
});

test('static: symlinks, dotfiles and unknown types are never listed', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mwstatic-'));
  await writeFile(path.join(dir, 'index.html'), 'ok');
  await writeFile(path.join(dir, '.env'), 'SECRET=1');
  await writeFile(path.join(dir, 'notes.md'), 'x');
  await mkdir(path.join(dir, 'sub'));
  await writeFile(path.join(dir, 'sub', 'a.js'), '1');
  let linked = false;
  try { await symlink(path.join(os.tmpdir()), path.join(dir, 'link')); linked = true; } catch {}
  const url = await serve(dir, t);
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(url + 'sub/a.js')).status, 200);
  for (const bad of ['.env', 'notes.md']) assert.equal((await fetch(url + bad)).status, 404, bad);
  if (linked) assert.equal((await fetch(url + 'link/anything')).status, 404);
});

test('speech: local voices only, bounded plain text, event gating', () => {
  const remote = { default: true, localService: false }, local = { lang: 'en-US', localService: true };
  assert.equal(localVoice([remote]), null);
  assert.equal(localVoice([remote, local]), local);
  assert.equal(localVoice([remote], 'en', undefined, true), remote);   // Firefox/Linux: speechd voices may lack localService
  assert.equal(localVoice([remote], 'en', undefined, false), null);
  assert.equal(Array.from(speechText('a'.repeat(500))).length, 240);
  assert.equal(speechText('Read https://example.org now'), 'Read link now');
  assert.equal(speechText('<speak><prosody rate="x-fast">hi</prosody></speak>').includes('<'), false);
  assert.deepEqual([speakerGain(160, true), speakerGain(-1, false), speakerGain(300, false), speakerGain(NaN, false)], [0, 0, 2, 1]);
  const s = { enabled: true, synced: true, chat: true, chatAllowed: true, status: true, generation: 1 };
  const e = { kind: 'chat', generation: 1 };
  assert.ok(maySpeak(e, s));
  for (const c of [{ private: true }, { muted: true }, { self: true }, { generation: 0 }, { kind: 'debug' }]) assert.equal(maySpeak({ ...e, ...c }, s), false);
  for (const c of [{ enabled: false }, { synced: false }, { deaf: true }, { transmitting: true }, { chatAllowed: false }]) assert.equal(maySpeak(e, { ...s, ...c }), false);
  assert.ok(maySpeak({ ...e, private: true }, { ...s, privateOptIn: true }));
  assert.ok(maySpeak({ ...e, self: true }, { ...s, selfOptIn: true }));
  assert.equal(maySpeak({ ...e, self: true }, { ...s, selfOptIn: false }), false);
  // desktop-Mumble-style status announcements
  assert.ok(maySpeak({ kind: 'joined', generation: 1 }, s));
  for (const kind of ['welcome', 'connecting', 'connected', 'mic', 'self', 'disconnected', 'error'])
    assert.ok(maySpeak({ kind, generation: 1 }, { ...s, synced: false, deaf: true }), kind);
  assert.equal(maySpeak({ kind: 'joined', generation: 1 }, { ...s, synced: false }), false);
  assert.equal(maySpeak({ kind: 'welcome', generation: 1 }, { ...s, status: false }), false);
  assert.equal(maySpeak({ kind: 'chat', generation: 1 }, { ...s, deaf: true }), false);
});

test('ip ranges: v4/v6 CIDR, merge, /64 grouping', () => {
  const r = new RangeSet();
  for (const c of ['10.0.0.0/8', '203.0.113.7', '2001:db8::/32', '1.2.3.0/24', '1.2.4.0/24', 'garbage', '300.1.1.1/8', '1.2.3.4/33']) r.add(c);
  r.finish();
  assert.equal(r.v4.length, 3);   // 1.2.3/24 + 1.2.4/24 merged
  for (const ip of ['10.255.0.1', '203.0.113.7', '::ffff:10.1.1.1', '2001:db8:1::5', '1.2.4.200']) assert.ok(r.has(ip), ip);
  for (const ip of ['11.0.0.1', '203.0.113.8', '2001:db9::1', 'not-an-ip', '']) assert.equal(r.has(ip), false, ip);
  assert.equal(subjectKey('2001:db8:980:1432:6700:2e9e:c3c4:a53a'), '2001:db8:980:1432::/64');
  assert.equal(subjectKey('2001:db8:980:1432::1'), '2001:db8:980:1432::/64');
  assert.equal(subjectKey('::ffff:8.8.8.8'), '8.8.8.8');
  assert.equal(parseCidr('1.2.3.4/0').start, 0n);
});

test('voice: strict client packet parser', () => {
  const ok = buildVoice(42, new Uint8Array([1, 2, 3]), true);
  const v = parseClientVoice(ok);
  assert.equal(v.sequence, 42); assert.equal(v.terminator, true); assert.deepEqual([...v.data], [1, 2, 3]);
  assert.equal(parseClientVoice(buildVoice(1, new Uint8Array(3), false, 5)), null);          // whisper target
  assert.equal(parseClientVoice(new Uint8Array([0x00, 1, 2, 3])), null);                     // CELT
  assert.equal(parseClientVoice(new Uint8Array([0x80, 0x05, 0x1f])), null);                  // truncated
  assert.equal(parseClientVoice(buildVoice(1, new Uint8Array(1200), false)), null);          // oversized
  for (let i = 0; i < 20000; i++) {   // random garbage never throws
    const b = new Uint8Array(1 + Math.floor(Math.random() * 40)).map(() => Math.random() * 256);
    parseClientVoice(b);
  }
});

test('protobuf decode: random garbage only ever throws cleanly', () => {
  const names = Object.values(MSG_NAME);
  for (let i = 0; i < 30000; i++) {
    const b = new Uint8Array(Math.floor(Math.random() * 64)).map(() => Math.random() * 256);
    const name = names[i % names.length];
    try { const m = decode(name, b); assert.equal(Object.getPrototypeOf(m), Object.prototype); assert.equal('__proto__' in m && m.__proto__ !== Object.prototype, false); } catch (e) { assert.ok(e instanceof Error); }
  }
});

test('filters: html stripping and link/name samples', () => {
  assert.equal(htmlToText('a<img src="data:x">b<script>x</script>&lt;b&gt;'), 'a [image] bx<b>');
  assert.ok(findUrl('e x a m p l e . c o m').hit);
  assert.equal(findUrl('ok. so what now').hit, false);
  for (const t of ['WWW,PORN,GOV', 'porn,gov', 'porndotgov', 'porn dawt gov', 'p.o.r.n.g.o.v', 'presidentialslutz com', 'vog.nrop', 'go to pornhub', 'only fans', 'WWW PORN', 'http porn', 'porn_dot_gov'])
    assert.ok(findUrl(t).hit, t);
  for (const t of ['the gov is bad', 'red team com on', 'period of time', 'nice combo', 'i have a com port', 'common sense'])
    assert.equal(findUrl(t).hit, false, t);
  assert.equal(checkName('Raccoon').hit, false);
});


test('Silk assets and scoped VOX worker policy', async t => {
  const url = await serve(PUBLIC, t);
  for (const key of ['user','user_comment','user_add','user_edit','user_delete','transmit_blue']) {
    const res = await fetch(url + 'icons/silk/' + key + '.png');
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  }
  const worker = await fetch(url + 'vox-worker.js?use-scheduling-api');
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-security-policy'), /'wasm-unsafe-eval'/);
  const page = await fetch(url);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /wasm-unsafe-eval|worker-src blob:/);
});
test('moderation defaults load and local overrides reload without committing terms', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mw-lists-'));
  const { rm, copyFile } = await import('node:fs/promises');
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'filters');
  await mkdir(dir);
  for (const name of ['filters.mjs', 'filters/moderation.gz']) {
    await copyFile(path.join(PUBLIC, '../server', name), path.join(root, name));
  }
  const { pathToFileURL } = await import('node:url');
  const filter = await import(pathToFileURL(path.join(root, 'filters.mjs')).href);
  const defaults = filter.loadLists().slurs;
  assert.ok(defaults > 0);
  const local = path.join(dir, 'slurs.txt');
  await writeFile(local, 'notebook # synthetic test term');
  assert.equal(filter.loadLists().slurs, 1);
  assert.ok(filter.checkName('N0t3b00k').hit);
  assert.ok(filter.checkSlurText('a notebook').hit);
  await rm(local);
  assert.equal(filter.loadLists().slurs, defaults);
});

test('local voice picker keeps one David and Zira per language and retains the saved URI', () => {
  const speaker = new Speaker({get: (_, fallback) => fallback}, () => ({}));
  const voice = (name, voiceURI) => ({name, voiceURI, lang:'en-US', localService:true});
  speaker.voices = [voice('Microsoft David Desktop - English', 'd1'), voice('Microsoft David', 'd2'),
    voice('Microsoft Zira', 'z1'), voice('Microsoft Zira Desktop', 'z2'),
    {...voice('Cloud', 'c'), localService:false}];
  speaker.prefs.voice = 'd2';
  assert.deepEqual(speaker.localVoices().map(v => v.voiceURI), ['d2', 'z1']);
});

test('SAM worker has isolated WebAssembly permission', async t => {
  const url = await serve(PUBLIC, t);
  const response = await fetch(url + 'sam-worker.js');
  assert.equal(response.status, 200);
  const policy = response.headers.get('content-security-policy');
  assert.match(policy, /'wasm-unsafe-eval'/);
  assert.doesNotMatch(policy, /blob:|'unsafe-eval'/);
});

test('speech continues during transmission by default and respects live preference changes', () => {
  const prefs = new Map();
  const store = { get: (k, fallback) => prefs.get(k) ?? fallback, set: (k, v) => prefs.set(k, v) };
  const state = { synced:true, generation:1, transmitting:true, chatAllowed:true };
  const speaker = new Speaker(store, () => state);
  speaker.api = {cancel() {}};
  const spoken = [];
  speaker.playDevice = ev => { spoken.push(ev.text); speaker.current = ev; speaker.busy = true; };
  speaker.say({kind:'chat', generation:1, text:'First'});
  speaker.pauseForTalk();
  assert.equal(speaker.busy, true);
  assert.deepEqual(spoken, ['First']);
  speaker.setPref('pauseOnTalk', true);
  assert.equal(new Speaker(store, () => state).prefs.pauseOnTalk, true);
  assert.equal(speaker.busy, false);
  speaker.say({kind:'moved', generation:1, text:'Second'});
  assert.equal(speaker.queue.length, 2);
  speaker.setPref('pauseOnTalk', false);
  assert.deepEqual(spoken, ['First', 'First']);
  assert.equal(speaker.queue[0].text, 'Second');
  speaker.cancel();
  state.deaf = true;
  speaker.say({kind:'chat', generation:1, text:'Muted'});
  assert.equal(speaker.busy, false);
});

test('private-message policy covers both directions and preserves channel chat and notices', () => {
  assert.equal(privateMessageBlocked({ session: [1] }), true);
  assert.equal(privateMessageBlocked({ session: [1], channel_id: [2], actor: 0 }), true);
  assert.equal(privateMessageBlocked({ session: [1], actor: 2 }, true), true);
  assert.equal(privateMessageBlocked({ session: [1] }, true), false);
  assert.equal(privateMessageBlocked({ channel_id: [0], actor: 2 }, true), false);
  assert.equal(privateMessageBlocked({ tree_id: [0] }), false);
});

test('private messages and profile blobs use native Mumble field numbers', () => {
  assert.deepEqual([...encode('TextMessage', { session: [7], message: 'A' })], [16, 7, 42, 1, 65]);
  assert.deepEqual([...encode('RequestBlob', { session_texture: [7], session_comment: [7] })], [8, 7, 16, 7]);
  const state = decode('UserState', Uint8Array.of(8, 7, 90, 1, 42, 114, 1, 65, 138, 1, 1, 99));
  assert.equal(state.session, 7);
  assert.equal(state.comment, 'A');
  assert.deepEqual([...state.texture], [42]);
  assert.deepEqual([...state.texture_hash], [99]);
});

test('overlapping sounds hold speech until the last source ends, including failed loads', async () => {
  const speaker = new Speaker({ get: (_, v) => v }, () => ({ synced:true, generation:1, chatAllowed:true }));
  const sounds = new MessageSounds(speaker);
  const spoken = [], sources = [];
  speaker.api = {};
  speaker.playDevice = ev => { spoken.push(ev.text); speaker.busy = true; };
  const ctx = {
    resume() {}, createGain: () => ({ gain:{}, disconnect() {} }),
    createBufferSource() {
      const source = { connect: () => ({connect() {}}), start() {}, stop() {}, disconnect() {} };
      sources.push(source);
      return source;
    },
  };
  sounds.cache.set('tone', Promise.resolve({duration:1}));
  const jobs = [sounds.play(ctx, 'tone'), sounds.play(ctx, 'tone')];
  for (let i = 0; i < 8; i++) speaker.say({kind:'chat', text:String(i), generation:1});
  await Promise.all(jobs);
  assert.equal(sources.length, 2);
  sources[1].onended();
  assert.deepEqual(spoken, []);
  sources[0].onended();
  assert.deepEqual(spoken, ['0']);
  assert.deepEqual(speaker.queue.map(e => e.text), ['1','2','3','4','5','6','7']);
  speaker.cancel();
  sounds.cache.set('bad', Promise.reject(Error('decode')));
  const bad = sounds.play(ctx, 'bad');
  speaker.say({kind:'chat', text:'next', generation:1});
  await assert.rejects(bad, /decode/);
  assert.deepEqual(spoken, ['0','next']);
});
