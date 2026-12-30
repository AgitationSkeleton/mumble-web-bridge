# Security

## Reporting

Please report vulnerabilities privately via GitHub's **"Report a vulnerability"** (Security tab), not in public issues.

## Design and threat model

A web visitor controls a full WebSocket client and can send anything. The bridge is built so that this gives them no more reach than a normal Mumble client, and less in several places.

| Area | What the bridge does |
|---|---|
| **Code execution** | No `eval`, `Function`, `vm`, `child_process` or dynamic imports anywhere. No file path is built from user input except the static handler, which serves exact file names found in `public/` at startup. It skips dotfiles, symlinks and unknown types, re-checks each canonical path, and is tested against `../`, `%2e%2e`, `..%2f` and NUL-suffix requests. |
| **Murmur's attack surface** | Every browser message is **decoded and re-encoded from a field allowlist** before it reaches Murmur. Voice must be Opus to the normal target, with at most 1000 bytes and no trailing data, and it's rebuilt before forwarding. Whisper targets, UDP crypto setup, channel edits, kicks, bans, ACLs, comments, textures and plugin data from browsers are dropped. Murmur never sees raw browser bytes. |
| **Parsing** | Hand-written, schema-driven protobuf decoder: unknown fields are skipped and output keys come only from the schema, so no prototype pollution. The voice and varint parsers are bounds-checked. All parsers are fuzz-tested in `npm test`. |
| **XSS in web clients** | Rich text from the server and other users is parsed with `DOMParser` and rebuilt node by node from an allowlist, never re-serialised. Links are limited to `http(s)`/`mumble`, and images to `data:image` only, so no remote loads track visitors. Names go through `textContent`. The CSP is `default-src 'none'; script-src 'self'`, with no inline script and no `unsafe-eval`; framing is denied. Browser users can only send escaped plain text. |
| **Logs** | All user-controlled values are JSON-quoted, so there's no log forging and no terminal escape sequences when admins read logs. |
| **Abuse and DoS** | Per-session rate limits on chat, voice, state changes and pings. IPv6 limits and bans group by /64. A global cap on new per-user addresses. HTTP header and request timeouts, a 256 KB frame limit, and slow readers are disconnected. One session's error never takes down the others. |
| **Client IPs** | Proxy headers are trusted only with `--trust-proxy` and only from loopback. The rightmost `X-Forwarded-For` entry is used, so a client-supplied IP is never trusted. |
| **Murmur TLS** | Murmur's certificate is usually self-signed. Run Murmur on the same machine, or pin it with `murmurCertSha256`. |
| **Speech** | Local device voices or optional local SAM and VoxTalk synthesis. Only the dedicated synthesis workers receive Wasm permission. Only VOX can use a blob worker for v86 scheduling. Text is stripped of markup and control characters and length-capped, so no SSML gets through. |

## Operator checklist

- Serve only over HTTPS, and set `origins` to your real URL.
- Run the bridge as an unprivileged user: code read-only, `data/` writable.
- Keep Murmur, Node.js, your proxy or cloudflared, and browsers updated. Run `npm ci` and `npm audit` after updates.
- `data/` holds IPs, nicknames and the text of blocked messages. Restrict access and set a retention period.
- Murmur's own port stays reachable by desktop clients. The bridge doesn't change Murmur's exposure.
