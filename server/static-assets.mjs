// Static file handler for the web client (adapted from the reviewed staging/security
// proposal). Only exact file names found in the client folder at startup are served:
// regular files with a known extension, no dotfiles, no symlinks, no directories.
// Each request is re-checked against its canonical path and streamed from an open
// handle. Add or rename client files -> restart the bridge (or reload the config).
import { open, realpath, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const TYPES = {
  '.wav': 'audio/wav',
  '.spd': 'application/octet-stream', '.sdf': 'application/octet-stream', '.lxa': 'application/octet-stream',
  '.wasm': 'application/wasm', '.mjs': 'text/javascript; charset=utf-8',
  '.bin': 'application/octet-stream', '.gz': 'application/gzip',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg',
  '.ttf': 'font/ttf', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; worker-src 'self'; " +
    "connect-src 'self'; media-src 'self'; font-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(), payment=(), usb=(), serial=(), hid=()',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store',
};

let assets = new Set();
let base = null;

export async function scanAssets(root) {
  base = await realpath(root);
  const found = new Set();
  async function walk(dir, rel, depth) {
    if (depth > 3) return;
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      const name = rel ? `${rel}/${ent.name}` : ent.name;
      const st = await lstat(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) await walk(full, name, depth + 1);
      else if (st.isFile() && TYPES[path.extname(ent.name).toLowerCase()] && /^[A-Za-z0-9._\/-]+$/.test(name)) found.add(name);
    }
  }
  await walk(base, '', 0);
  assets = found;
  return found.size;
}

export async function serveAssets(req, res) {
  let handle;
  const finish = (code) => { res.writeHead(code); res.end(); };
  try {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return finish(405); }
    const route = String(req.url || '').split('?', 1)[0];
    const name = route === '/' ? 'index.html' : route.slice(1);
    if (!route.startsWith('/') || !base || !assets.has(name)) return finish(404);
    const file = await realpath(path.join(base, name));
    if (path.relative(base, file) !== path.normalize(name)) return finish(404);
    if (name === 'xpvoice-worker.js') {   // Microsoft Sam/Mike/Mary reconstruction, runs in the browser
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
    }
    if (name === 'opus-worker.js') {   // libopus fallback for browsers without WebCodecs audio
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
    }
    if (name === 'sam-worker.js') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
    }
    if (name === 'vox-worker.js') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self'");
    }
    handle = await open(file, 'r');
    const st = await handle.stat();
    if (!st.isFile()) return finish(404);
    const type = TYPES[path.extname(name).toLowerCase()];
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', st.size);
    res.setHeader('Cache-Control', type.startsWith('image/') ? 'public, max-age=86400' : 'no-cache');
    if (req.method === 'HEAD') return finish(200);
    await pipeline(handle.createReadStream({ autoClose: false }), res);
  } catch (error) {
    if (res.destroyed || res.headersSent) res.destroy();
    else finish(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code) ? 404 : 500);
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}
