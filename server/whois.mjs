#!/usr/bin/env node
// Look up browser users.
//   node server/whois.mjs 127.100.0.5   -> real IP behind a Murmur-side address, plus their joins
//   node server/whois.mjs 203.0.113.7   -> its Murmur-side address, plus joins
//   node server/whois.mjs SomeName      -> joins using that nickname (case-insensitive)
//   node server/whois.mjs --blocked [N] -> last N blocked nicknames/messages (default 20)
//   add --data <dir> to read another data folder
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { subjectKey } from './iprange.mjs';

const argv = process.argv.slice(2);
const di = argv.indexOf('--data');
const DATA = di >= 0 ? argv.splice(di, 2)[1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const readJsonl = (f) => { try { return fs.readFileSync(path.join(DATA, f), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
let ipmap = { map: {} };
try { ipmap = JSON.parse(fs.readFileSync(path.join(DATA, 'ipmap.json'), 'utf8')); } catch {}
const reverse = Object.fromEntries(Object.entries(ipmap.map).map(([ip, a]) => [a, ip]));

const q = argv[0];
if (!q) { console.log('usage: whois.mjs <127.100.x.y | real-ip | nickname | --blocked [N]>'); process.exit(1); }
if (q === '--blocked') {
  const n = Number(argv[1] || 20);
  for (const e of readJsonl('moderation.log').slice(-n)) console.log(`${e.t}  ${e.kind}/${e.rule || '-'}  ip=${e.ip}${e.as ? ' as=' + e.as : ''}  name=${e.name ?? '-'}  match=${JSON.stringify(e.match ?? '')}  text=${JSON.stringify(e.text ?? '')}`);
  process.exit(0);
}
let ips = new Set();
if (reverse[q]) { ips.add(reverse[q].replace(/::\/64$/, '::')); console.log(`${q} = real IP ${reverse[q]}`); }
else if (ipmap.map[subjectKey(q)]) { ips.add(q); console.log(`${q} (${subjectKey(q)}) appears in Murmur as ${ipmap.map[subjectKey(q)]}`); }
const joins = readJsonl('joins.log');
const keys = new Set([...ips].map(subjectKey));
const hits = joins.filter((e) => keys.has(subjectKey(e.ip)) || (!ips.size && String(e.name).toLowerCase() === q.toLowerCase()));
if (!ips.size) for (const e of hits) ips.add(e.ip);
if (!hits.length && !ips.size) { console.log('no matches'); process.exit(0); }
for (const ip of ips) if (!reverse[q] && !ipmap.map[subjectKey(q)]) console.log(`${ip} appears in Murmur as ${ipmap.map[subjectKey(ip)] ?? '(not mapped: perUserAddresses was off)'}`);
console.log(`${hits.length} join(s):`);
for (const e of hits.slice(-30)) console.log(`  ${e.t}  ${JSON.stringify(e.name)}  ip=${e.ip}${e.as ? ' as=' + e.as : ''}`);
