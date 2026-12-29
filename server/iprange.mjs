// IPv4/IPv6 range sets: CIDR lists merged into sorted intervals, binary-searched.
// Used for bannedIps and the per-country range lists in data/geo/.
import net from 'node:net';

function v4ToBig(ip) {
  const p = ip.split('.').map(Number);
  return BigInt(((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0);
}
function v6ToBig(ip) {
  let s = ip.toLowerCase();
  const pct = s.indexOf('%'); if (pct >= 0) s = s.slice(0, pct);
  // embedded IPv4 tail (::ffff:1.2.3.4)
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) { const v = Number(v4ToBig(m[2])); s = m[1] + ((v >>> 16) & 0xffff).toString(16) + ':' + (v & 0xffff).toString(16); }
  const [h, t] = s.split('::');
  const hp = h ? h.split(':') : [], tp = t ? t.split(':') : [];
  const parts = s.includes('::') ? [...hp, ...Array(8 - hp.length - tp.length).fill('0'), ...tp] : hp;
  let v = 0n;
  for (const x of parts) v = (v << 16n) | BigInt(parseInt(x || '0', 16));
  return v;
}

export function normIp(ip) {
  ip = String(ip || '').trim();
  return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

// Returns {v6, start, end} (BigInt) or null.
export function parseCidr(text) {
  const [ip, bitsStr] = String(text).trim().split('/');
  const v4 = net.isIPv4(ip), v6 = !v4 && net.isIPv6(ip);
  if (!v4 && !v6) return null;
  const width = v4 ? 32 : 128;
  const bits = bitsStr === undefined ? width : Number(bitsStr);
  if (!Number.isInteger(bits) || bits < 0 || bits > width) return null;
  const base = v4 ? v4ToBig(ip) : v6ToBig(ip);
  const host = (1n << BigInt(width - bits)) - 1n;
  const start = base & ~host & ((1n << BigInt(width)) - 1n);
  return { v6, start, end: start | host };
}

export class RangeSet {
  constructor() { this.v4 = []; this.v6 = []; this.count = 0; }
  add(cidr) {
    const r = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
    if (!r) return false;
    (r.v6 ? this.v6 : this.v4).push([r.start, r.end]);
    this.count++;
    return true;
  }
  addLines(text) {
    let n = 0;
    for (const line of String(text).split(/\r?\n/)) {
      const l = line.replace(/#.*/, '').trim();
      if (l && this.add(l)) n++;
    }
    return n;
  }
  finish() {
    for (const key of ['v4', 'v6']) {
      const arr = this[key].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const out = [];
      for (const r of arr) {
        const last = out[out.length - 1];
        if (last && r[0] <= last[1] + 1n) { if (r[1] > last[1]) last[1] = r[1]; }
        else out.push([r[0], r[1]]);
      }
      this[key] = out;
    }
    return this;
  }
  has(ip) {
    ip = normIp(ip);
    let arr, v;
    if (net.isIPv4(ip)) { arr = this.v4; v = v4ToBig(ip); }
    else if (net.isIPv6(ip)) { arr = this.v6; v = v6ToBig(ip); }
    else return false;
    let lo = 0, hi = arr.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (v < arr[mid][0]) hi = mid - 1;
      else if (v > arr[mid][1]) lo = mid + 1;
      else return true;
    }
    return false;
  }
}

// Key used to group one "user" for limits and the Murmur-side address map:
// IPv4 address as-is, IPv6 by its /64 (one household/device usually owns a whole /64).
export function subjectKey(ip) {
  ip = normIp(ip);
  if (!net.isIPv6(ip)) return ip;
  const v = v6ToBig(ip) >> 64n;
  const parts = [];
  for (let i = 3; i >= 0; i--) parts.push(((v >> BigInt(i * 16)) & 0xffffn).toString(16));
  return parts.join(':') + '::/64';
}
