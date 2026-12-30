// Minimal protobuf codec for the subset of Mumble.proto the web client uses,
// plus Mumble's own varint + legacy (pre-1.5) voice packet format.

export const MSG = {
  Version: 0, UDPTunnel: 1, Authenticate: 2, Ping: 3, Reject: 4, ServerSync: 5,
  ChannelRemove: 6, ChannelState: 7, UserRemove: 8, UserState: 9, BanList: 10,
  TextMessage: 11, PermissionDenied: 12, ACL: 13, QueryUsers: 14, CryptSetup: 15,
  ContextActionModify: 16, ContextAction: 17, UserList: 18, VoiceTarget: 19,
  PermissionQuery: 20, CodecVersion: 21, UserStats: 22, RequestBlob: 23,
  ServerConfig: 24, SuggestConfig: 25, PluginDataTransmission: 26,
};
export const MSG_NAME = Object.fromEntries(Object.entries(MSG).map(([k, v]) => [v, k]));

// field number -> [name, type, repeated?]
const S = {
  Version: { 1: ['version_v1', 'uint32'], 5: ['version_v2', 'uint64'], 2: ['release', 'string'], 3: ['os', 'string'], 4: ['os_version', 'string'] },
  UDPTunnel: { 1: ['packet', 'bytes'] },
  Authenticate: { 1: ['username', 'string'], 2: ['password', 'string'], 3: ['tokens', 'string', 1], 4: ['celt_versions', 'int32', 1], 5: ['opus', 'bool'], 6: ['client_type', 'int32'] },
  Ping: { 1: ['timestamp', 'uint64'], 2: ['good', 'uint32'], 3: ['late', 'uint32'], 4: ['lost', 'uint32'], 5: ['resync', 'uint32'], 6: ['udp_packets', 'uint32'], 7: ['tcp_packets', 'uint32'], 8: ['udp_ping_avg', 'float'], 9: ['udp_ping_var', 'float'], 10: ['tcp_ping_avg', 'float'], 11: ['tcp_ping_var', 'float'] },
  Reject: { 1: ['type', 'uint32'], 2: ['reason', 'string'] },
  ServerSync: { 1: ['session', 'uint32'], 2: ['max_bandwidth', 'uint32'], 3: ['welcome_text', 'string'], 4: ['permissions', 'uint64'] },
  ChannelRemove: { 1: ['channel_id', 'uint32'] },
  ChannelState: { 1: ['channel_id', 'uint32'], 2: ['parent', 'uint32'], 3: ['name', 'string'], 4: ['links', 'uint32', 1], 5: ['description', 'string'], 6: ['links_add', 'uint32', 1], 7: ['links_remove', 'uint32', 1], 8: ['temporary', 'bool'], 9: ['position', 'int32'], 10: ['description_hash', 'bytes'], 11: ['max_users', 'uint32'], 12: ['is_enter_restricted', 'bool'], 13: ['can_enter', 'bool'] },
  UserRemove: { 1: ['session', 'uint32'], 2: ['actor', 'uint32'], 3: ['reason', 'string'], 4: ['ban', 'bool'] },
  UserState: { 1: ['session', 'uint32'], 2: ['actor', 'uint32'], 3: ['name', 'string'], 4: ['user_id', 'uint32'], 5: ['channel_id', 'uint32'], 6: ['mute', 'bool'], 7: ['deaf', 'bool'], 8: ['suppress', 'bool'], 9: ['self_mute', 'bool'], 10: ['self_deaf', 'bool'], 11: ['texture', 'bytes'], 14: ['comment', 'string'], 15: ['hash', 'string'], 16: ['comment_hash', 'bytes'], 17: ['texture_hash', 'bytes'], 18: ['priority_speaker', 'bool'], 19: ['recording', 'bool'] },
  TextMessage: { 1: ['actor', 'uint32'], 2: ['session', 'uint32', 1], 3: ['channel_id', 'uint32', 1], 4: ['tree_id', 'uint32', 1], 5: ['message', 'string'] },
  PermissionDenied: { 1: ['permission', 'uint32'], 2: ['channel_id', 'uint32'], 3: ['session', 'uint32'], 4: ['reason', 'string'], 5: ['type', 'uint32'], 6: ['name', 'string'] },
  CodecVersion: { 1: ['alpha', 'int32'], 2: ['beta', 'int32'], 3: ['prefer_alpha', 'bool'], 4: ['opus', 'bool'] },
  PermissionQuery: { 1: ['channel_id', 'uint32'], 2: ['permissions', 'uint32'], 3: ['flush', 'bool'] },
  ServerConfig: { 1: ['max_bandwidth', 'uint32'], 2: ['welcome_text', 'string'], 3: ['allow_html', 'bool'], 4: ['message_length', 'uint32'], 5: ['image_message_length', 'uint32'], 6: ['max_users', 'uint32'], 7: ['recording_allowed', 'bool'] },
  SuggestConfig: { 1: ['version_v1', 'uint32'], 4: ['version_v2', 'uint64'], 2: ['positional', 'bool'], 3: ['push_to_talk', 'bool'] },
  UserStats: { 1: ['session', 'uint32'], 2: ['stats_only', 'bool'] },
  BanList: { 2: ['query', 'bool'] },
  RequestBlob: { 1: ['session_texture', 'uint32', 1], 2: ['session_comment', 'uint32', 1], 3: ['channel_description', 'uint32', 1] },
};
const BY_NAME = {};
for (const [msg, fields] of Object.entries(S)) {
  BY_NAME[msg] = {};
  for (const [no, [name, type, rep]] of Object.entries(fields)) BY_NAME[msg][name] = [Number(no), type, !!rep];
}

const te = new TextEncoder();
const td = new TextDecoder();

// ---------- protobuf decode ----------
function readVarint(b, p) {
  let lo = 0, hi = 0, shift = 0, byte;
  do {
    if (p.i >= b.length) throw new Error('truncated varint');
    byte = b[p.i++];
    if (shift < 28) lo |= (byte & 0x7f) << shift;
    else if (shift === 28) { lo |= (byte & 0x0f) << 28; hi |= (byte & 0x7f) >> 4; }
    else hi |= (byte & 0x7f) << (shift - 32);
    shift += 7;
  } while (byte & 0x80);
  p.lo = lo | 0;
  return (hi >>> 0) * 4294967296 + (lo >>> 0);
}

function decodeValue(type, b, p, wire) {
  switch (type) {
    case 'uint32': case 'uint64': return readVarint(b, p);
    case 'int32': readVarint(b, p); return p.lo;
    case 'bool': return readVarint(b, p) !== 0;
    case 'float': { const v = new DataView(b.buffer, b.byteOffset + p.i, 4).getFloat32(0, true); p.i += 4; return v; }
    default: throw new Error('bad type ' + type + ' wire ' + wire);
  }
}

export function decode(msgName, bytes) {
  const schema = S[msgName];
  const out = {};
  if (!schema) return out;
  const b = bytes, p = { i: 0 };
  while (p.i < b.length) {
    const key = readVarint(b, p);
    const no = Math.floor(key / 8), wire = key & 7;
    const f = schema[no];
    if (!f) { skip(b, p, wire); continue; }
    const [name, type, rep] = f;
    let vals;
    if (wire === 2) {
      const len = readVarint(b, p);
      const end = p.i + len;
      if (end > b.length) throw new Error('truncated field');
      if (type === 'string') vals = [td.decode(b.subarray(p.i, end))];
      else if (type === 'bytes') vals = [b.slice(p.i, end)];
      else { // packed repeated scalars
        vals = [];
        const q = { i: p.i };
        const sub = b.subarray(0, end);
        while (q.i < end) vals.push(decodeValue(type, sub, q, 0));
      }
      p.i = end;
    } else if (wire === 0 || wire === 5) {
      vals = [decodeValue(type, b, p, wire)];
    } else { skip(b, p, wire); continue; }
    if (rep) (out[name] ||= []).push(...vals);
    else out[name] = vals[vals.length - 1];
  }
  return out;
}

function skip(b, p, wire) {
  if (wire === 0) readVarint(b, p);
  else if (wire === 1) p.i += 8;
  else if (wire === 2) { const l = readVarint(b, p); p.i += l; }
  else if (wire === 5) p.i += 4;
  else throw new Error('unsupported wire type ' + wire);
}

// ---------- protobuf encode ----------
function pushVarint(arr, v) {
  if (typeof v === 'boolean') v = v ? 1 : 0;
  if (v < 0) { // int32 negative -> 10-byte two's complement
    let x = BigInt.asUintN(64, BigInt(v));
    while (x >= 0x80n) { arr.push(Number(x & 0x7fn) | 0x80); x >>= 7n; }
    arr.push(Number(x)); return;
  }
  while (v >= 0x80) { arr.push((v % 128) | 0x80); v = Math.floor(v / 128); }
  arr.push(v);
}

export function encode(msgName, obj) {
  const fields = BY_NAME[msgName];
  const arr = [];
  for (const [name, val] of Object.entries(obj)) {
    if (val === undefined || val === null) continue;
    const f = fields[name];
    if (!f) throw new Error(`unknown field ${msgName}.${name}`);
    const [no, type, rep] = f;
    const list = rep ? val : [val];
    for (const v of list) {
      if (type === 'string' || type === 'bytes') {
        const data = type === 'string' ? te.encode(v) : v;
        pushVarint(arr, no * 8 + 2); pushVarint(arr, data.length);
        for (let i = 0; i < data.length; i++) arr.push(data[i]);
      } else if (type === 'float') {
        pushVarint(arr, no * 8 + 5);
        const fb = new Uint8Array(4); new DataView(fb.buffer).setFloat32(0, v, true);
        arr.push(...fb);
      } else {
        pushVarint(arr, no * 8); pushVarint(arr, v);
      }
    }
  }
  return new Uint8Array(arr);
}

// One Mumble TCP frame: u16 type, u32 length, payload.
export function frame(type, payload) {
  const out = new Uint8Array(6 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, type); dv.setUint32(2, payload.length);
  out.set(payload, 6);
  return out;
}

// ---------- Mumble varint (used inside voice packets) ----------
export function mumbleVarintRead(b, p) {
  const v = b[p.i++];
  if ((v & 0x80) === 0x00) return v & 0x7f;
  if ((v & 0xc0) === 0x80) return ((v & 0x3f) << 8) | b[p.i++];
  if ((v & 0xf0) === 0xf0) {
    switch (v & 0xfc) {
      case 0xf0: { const r = ((b[p.i] << 24) | (b[p.i + 1] << 16) | (b[p.i + 2] << 8) | b[p.i + 3]) >>> 0; p.i += 4; return r; }
      case 0xf4: { let r = 0; for (let k = 0; k < 8; k++) r = r * 256 + b[p.i++]; return r; }
      case 0xf8: return -mumbleVarintRead(b, p);
      case 0xfc: return ~(v & 0x03);
    }
  }
  if ((v & 0xf0) === 0xe0) { const r = ((v & 0x0f) << 24) | (b[p.i] << 16) | (b[p.i + 1] << 8) | b[p.i + 2]; p.i += 3; return r >>> 0; }
  if ((v & 0xe0) === 0xc0) { const r = ((v & 0x1f) << 16) | (b[p.i] << 8) | b[p.i + 1]; p.i += 2; return r; }
  throw new Error('bad mumble varint');
}

export function mumbleVarintWrite(arr, v) {
  if (v < 0x80) arr.push(v);
  else if (v < 0x4000) arr.push((v >> 8) | 0x80, v & 0xff);
  else if (v < 0x200000) arr.push((v >> 16) | 0xc0, (v >> 8) & 0xff, v & 0xff);
  else if (v < 0x10000000) arr.push((v >> 24) | 0xe0, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
  else arr.push(0xf0, (v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
}

// ---------- legacy voice packets (UDPTunnel payload) ----------
export const VOICE_OPUS = 4;
export const VOICE_PING = 1;

// server -> client: header, session, sequence, opus header (size|terminator), data
export function parseVoice(b) {
  if (b.length < 2) return null;
  const type = b[0] >> 5, target = b[0] & 0x1f;
  if (type !== VOICE_OPUS) return { type };
  try {
    const p = { i: 1 };
    const session = mumbleVarintRead(b, p);
    const sequence = mumbleVarintRead(b, p);
    const hdr = mumbleVarintRead(b, p);
    if (![session, sequence, hdr].every(Number.isSafeInteger) || p.i > b.length) return null;
    const size = hdr & 0x1fff;
    const terminator = (hdr & 0x2000) !== 0;
    if (p.i + size > b.length) return null;
    return { type, target, session, sequence, terminator, data: b.subarray(p.i, p.i + size) };
  } catch { return null; }
}

// client -> server, strict: Opus to normal target only, bounded sizes, no trailing
// positional data. Returns null for anything else so the bridge can drop it.
export function parseClientVoice(b, maxOpus = 1000) {
  if (!b || b.length < 3 || b.length > maxOpus + 16) return null;
  const type = b[0] >> 5, target = b[0] & 0x1f;
  if (type !== VOICE_OPUS || target !== 0) return null;
  try {
    const p = { i: 1 };
    const sequence = mumbleVarintRead(b, p);
    const hdr = mumbleVarintRead(b, p);
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence >= 0x10000000 || !Number.isSafeInteger(hdr) || hdr < 0 || hdr > 0x3fff || p.i > b.length) return null;
    const size = hdr & 0x1fff;
    if (size > maxOpus || p.i + size > b.length) return null;
    return { sequence, terminator: (hdr & 0x2000) !== 0, data: b.subarray(p.i, p.i + size) };
  } catch { return null; }
}

// client -> server: header, sequence, opus header, data
export function buildVoice(sequence, data, terminator, target = 0) {
  const arr = [(VOICE_OPUS << 5) | (target & 0x1f)];
  mumbleVarintWrite(arr, sequence);
  mumbleVarintWrite(arr, data.length | (terminator ? 0x2000 : 0));
  const out = new Uint8Array(arr.length + data.length);
  out.set(arr, 0); out.set(data, arr.length);
  return out;
}
