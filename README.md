# mumble-web-bridge

A self-hosted browser client for [Mumble](https://www.mumble.info/). Visitors open a web page and join your Mumble server with voice and chat, with nothing to install.

```
browser ──HTTPS/WSS──> your reverse proxy or tunnel ──> bridge (127.0.0.1:8796) ──TLS──> Murmur
```

- **Voice over one WebSocket.** Opus is encoded and decoded in the browser with WebCodecs and tunnelled through Mumble's `UDPTunnel`. No WebRTC, no UDP ports and no TURN server.
- **No build step.** The client is plain ES modules and the bridge is one Node.js process. The only dependency is [`ws`](https://github.com/websockets/ws).
- **Your Murmur stays as it is.** The bridge is an ordinary Mumble client to it: it works with Murmur/mumble-server 1.4 and 1.5 and uses the legacy voice format.
- **Hardened.** Every browser message is re-encoded from an allowlist before it reaches Murmur, and the client runs under a strict CSP. See [SECURITY.md](SECURITY.md).
- **Moderation tools**, all optional:
  - per-user addresses so normal Mumble bans work on web users
  - join logs and IP/CIDR bans
  - country IP-range blocking
  - a text-chat toggle, strict link blocking (on by default) and slur filters (off by default)
- **Client features:**
  - channel tree and chat
  - talk modes: voice activity, push-to-talk and continuous
  - per-user "mute for me" and volume
  - spoken events and your own sent messages, using on-device voices
  - [19 selectable themes](#themes), including an optional animated underwater background
  - a phone layout

Voice needs a browser with WebCodecs audio, which current Chrome, Edge, Opera and Firefox have. Other browsers can still chat.

## Windows XP voices (Microsoft Sam, Mike, Mary)

These run **in the visitor's browser**. The engine is [ms-sam-mike-mary-decomp](https://github.com/KamiKitsune420/ms-sam-mike-mary-decomp) (MIT), a portable C reconstruction of the XP engine with no Microsoft code, compiled to `public/xpvoice.wasm` (see `tools/xpvoice/`). `public/xpvoice-worker.js` downloads the wasm and the voice's data on first use and runs under a wasm-only CSP; the server only serves static files.

To turn it on:
1. Put your own copies of `Sam.spd`, `Sam.sdf`, `Mike.spd`, `Mike.sdf`, `Mary.spd`, `Mary.sdf`, `LTTS1033.LXA` and `r1033tts.LXA` in `public/xpvoices/`. They're Microsoft's files, from a Windows XP install or the SAPI 5.1 runtime, and are kept out of git.
2. Set `SITE.xpVoices` to `['Sam', 'Mike', 'Mary']` in `public/config.js`.

The speech setting **Automatic** then uses Microsoft Sam; it's the default. Downloads are about 3 MB for Sam (voice plus lexicons) and about 2 MB for each further voice.

## Browser compatibility

- **Voice:** WebCodecs Opus when the browser has it. Otherwise libopus 1.6.1 runs in WebAssembly in a dedicated worker (`public/opus-worker.js` and `opus.wasm`; provenance and build in `public/opus/README.txt` and `tools/build_opus_wasm.py`). This covers Firefox ESR 128 (WebCodecs audio arrived in Firefox 130) and Pale Moon. If the microphone runs at a different sample rate than the 48 kHz playback context, which Firefox can't connect, capture runs in a context at the device's native rate and is resampled to 48 kHz.
- **Speech:** on Firefox and its forks every OS voice counts as local, since they have no network voices. Linux speech-dispatcher voices may not be flagged local. With **Device default** and no usable device voice, common on Linux, SAM speaks instead.

## Private messages and profiles

When private messaging is enabled, right-click a user in the channel tree or select them and press Shift+F10. **Send private message** opens a separate composer addressed to that user. Enter sends and Escape cancels. Channel drafts stay separate. Messages use Mumble's session routing and are subject to server permissions and bridge filters. They are not end-to-end encrypted.

**View comment and avatar** opens the user's Mumble profile, including your own. The client requests missing profile data on demand and sanitizes formatted comments. It supports PNG, JPEG, GIF, WebP and BMP avatars up to 1 MiB.

## Themes

Choose a theme on the **Connect** screen or under **Settings → Appearance**. Your browser remembers your choice. Animated Underwater is the default. Switching themes stops the previous animation. The underwater and fire themes share your animation preferences.

Select a preview to see the full-size screenshot. All 19 previews show the generic client with its default configuration.

| Animated Underwater | Windows 98 Classic |
| --- | --- |
| [![Animated Underwater preview](docs/themes/ocean.png)](docs/themes/ocean.png) | [![Windows 98 Classic preview](docs/themes/classic.png)](docs/themes/classic.png) |

| Windows XP Luna Blue | Windows XP Olive Green |
| --- | --- |
| [![Windows XP Luna Blue preview](docs/themes/blue.png)](docs/themes/blue.png) | [![Windows XP Olive Green preview](docs/themes/olive.png)](docs/themes/olive.png) |

| Windows XP Silver | Windows XP Embedded |
| --- | --- |
| [![Windows XP Silver preview](docs/themes/silver.png)](docs/themes/silver.png) | [![Windows XP Embedded preview](docs/themes/embedded.png)](docs/themes/embedded.png) |

| Windows XP Royale | Windows XP Royale Dark |
| --- | --- |
| [![Windows XP Royale preview](docs/themes/royale.png)](docs/themes/royale.png) | [![Windows XP Royale Dark preview](docs/themes/royale-dark.png)](docs/themes/royale-dark.png) |

| Windows XP Zune | Old Steam Green |
| --- | --- |
| [![Windows XP Zune preview](docs/themes/zune.png)](docs/themes/zune.png) | [![Old Steam Green preview](docs/themes/steam.png)](docs/themes/steam.png) |

| DOS · White on Black | Hacker Terminal · Green on Black |
| --- | --- |
| [![DOS · White on Black preview](docs/themes/dos.png)](docs/themes/dos.png) | [![Hacker Terminal · Green on Black preview](docs/themes/terminal.png)](docs/themes/terminal.png) |

| Signal Simulator | VOTV Old |
| --- | --- |
| [![Signal Simulator preview](docs/themes/signalsim.png)](docs/themes/signalsim.png) | [![VOTV Old preview](docs/themes/votv-old.png)](docs/themes/votv-old.png) |

| VOTV New | TempleOS |
| --- | --- |
| [![VOTV New preview](docs/themes/votv-new.png)](docs/themes/votv-new.png) | [![TempleOS preview](docs/themes/temple.png)](docs/themes/temple.png) |

| REDchanit | Vio's Arcade | 4chan Yotsuba B |
| --- | --- | --- |
| [![REDchanit preview](docs/themes/redchanit.png)](docs/themes/redchanit.png) | [![Vio's Arcade preview](docs/themes/viosarcade.png)](docs/themes/viosarcade.png) | [![Yotsuba B preview](docs/themes/yotsuba.png)](docs/themes/yotsuba.png) |

### Design credits

- **REDchanit** and **Vio's Arcade** use the original [red fire](https://github.com/AgitationSkeleton/agitationskeleton.github.io/blob/HEAD/images/fire.gif) and [purple fire](https://github.com/AgitationSkeleton/viosarcade/blob/HEAD/images/purplefire.gif) from their respective websites. The previews are still frames. Settings controls animation across the underwater and fire themes.
- **4chan Yotsuba B** uses the imageboard's light blue reply panels, green names and red headings, recreated with CSS.

- **Animated Underwater** uses this project's WebGL and Canvas renderers and a blue interface inspired by the Mumble desktop client. **DOS** and **Hacker Terminal** are original CSS interpretations of monochrome text displays.
- **Windows 98 Classic** and **XP Luna Blue, Olive Green and Silver** draw on Microsoft's classic desktop styles. Web UI references include [98.css](https://github.com/jdan/98.css) and [XP.css](https://github.com/botoxparty/XP.css).
- **XP Embedded, Royale, Royale Dark (Noir) and Zune** use the [B00merang Project's Windows XP themes](https://github.com/B00merang-Project/Windows-XP) as visual references. The browser controls are drawn with CSS.
- **Old Steam Green** follows the 2003-era Valve VGUI palette and controls in [VoxTalk](https://github.com/AgitationSkeleton/voxtalk).
- **Signal Simulator, VOTV Old and VOTV New** follow the phosphor, monochrome and amber displays in [Stellarium VOTV SignalSim Panel](https://github.com/AgitationSkeleton/stellarium-votv-signalsim-panel). The typefaces are Share Tech Mono, VT323 and Orbitron.
- **TempleOS** uses printable ASCII outlines converted from the [standard 8×8 font](https://github.com/cia-foundation/TempleOS/blob/master/Kernel/FontStd.HC), credited to FreeDOS in the [TempleOS credits](https://github.com/cia-foundation/TempleOS/blob/master/Doc/Credits.DD).

These are unofficial themes. Fonts are served locally. See [third-party notices](NOTICE.md) for sources and licenses.


## Message sounds and Bliss

In **Settings > Message sounds**, choose a sound, preview it, set its volume and choose whether your own messages play it. Sounds start off. Overlapping alerts play together. Speech that has already started can finish, and queued speech starts after the last alert ends. The queue holds up to 64 entries for up to two minutes.

Under **Settings > Appearance**, choose any Windows XP theme to enable Bliss and independently toggle translucent chat and channel panels. The wallpaper fills the viewport without stretching, cropping the edges when necessary.

For self-hosting, put notification WAV files under `public/sounds/` and map filenames without extensions to display names in `SITE.messageSounds` in `public/config.js`. To enable the wallpaper option, supply `public/bliss.jpg` and set `SITE.bliss` to true. Reload the bridge config after adding files.

## Silk icons and local speech

**Settings > Appearance > Silk menu and toolbar icons** is on by default and saved independently of the channel and user icons. The [FamFamFam Silk icons](https://github.com/legacy-icons/famfamfam-silk) are by Mark James, licensed under [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/).

**Settings → Appearance → Silk channel and user icons** is on by default. Channels use a transmitter. Speaking and muted states take precedence over account icons. The account marker is informational only. SuperUser (ID 0) is identified automatically. To label additional admins, set `adminUserIds` in `public/config.js` to their numeric registered Mumble IDs. The normal roster does not provide admin group membership. This list is visible to browsers and grants no permissions.

| Channel | Guest | Registered | Admin | Speaking | Muted |
| --- | --- | --- | --- | --- | --- |
| ![Transmitter](public/icons/silk/transmit_blue.png) | ![User](public/icons/silk/user.png) | ![Registered](public/icons/silk/user_add.png) | ![Admin](public/icons/silk/user_edit.png) | ![Speaking](public/icons/silk/user_comment.png) | ![Muted](public/icons/silk/user_delete.png) |

[Silk by Mark James](https://www.famfamfam.com/lab/icons/silk/) is licensed under [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/). The icons come from [legacy-icons/famfamfam-silk](https://github.com/legacy-icons/famfamfam-silk).

**Settings → Speech → Voice** defaults to a local device voice. Speech continues while you transmit unless you enable **Pause speech while I talk**. With that option on, interrupted messages restart when you stop talking.

**SAM (Software Automatic Mouth)** is the 1982 English synthesizer, distinct from Microsoft Sam. It runs locally at 22,050 Hz using [s-macke/SAM](https://github.com/s-macke/SAM/tree/a7b36efac730957b59471a42a45fd779f94d77dd) compiled to WebAssembly. The module loads only on first use. The voice picker also lists local browser voices, with duplicate David and Zira registrations combined by language.

The public checkout omits the compiled engine. Review [upstream's licensing note](https://github.com/s-macke/SAM#license) before hosting the module. With a local checkout of the linked revision, Python 3.10+ and Zig 0.13.0 on PATH, run `python build-sam.py /path/to/SAM`, set `sam: true` in public/config.js and restart the bridge. The generated public/sam.wasm is ignored by Git.

When enabled by the operator, **VOX (VoxTalk)** synthesizes English speech locally in a worker. Its first use downloads about 6 MB from this site and the emulator allocates 128 MiB of guest memory. The worker exits after a minute of inactivity. Text stays in the browser. Chat cannot trigger VoxTalk sound commands.



The generic checkout leaves VOX disabled. To enable it, obtain a local [VoxTalk checkout](https://github.com/AgitationSkeleton/voxtalk/tree/6669363e7f272559c3da0aa5cb72d8cee4e13995) with built docs and review [the third-party notices](https://github.com/AgitationSkeleton/voxtalk/blob/main/THIRD_PARTY_NOTICES.md). Only install components you can distribute to visitors. Run `node install-vox.mjs /path/to/voxtalk` from this repository, set `vox: true` in `public/config.js`, and restart the bridge. The installer copies the locally supplied FlexTalk runtime, VoxTalk code, v86 and notices to the ignored `public/vox/` directory. It excludes game sound effects and MP3 encoding. The reverse proxy must preserve the worker-specific Content Security Policy.

## Setup guide

### 1. Requirements

- A Mumble server (Murmur / mumble-server) **1.4 or newer** that you run.
- **Node.js 20 or newer** on the same machine, or one that can reach Murmur.
- A way to serve HTTPS: a domain and a reverse proxy (Caddy or nginx), or a Cloudflare Tunnel. Browsers only allow microphones and secure WebSockets on HTTPS pages (localhost is the exception, for testing).

### 2. Install

```sh
git clone https://github.com/AgitationSkeleton/mumble-web-bridge.git
cd mumble-web-bridge
npm ci
npm test            # optional: runs the unit tests
```

### 3. Configure the client page

Edit **`public/config.js`**: server name, address, desktop `mumble://` link and optional channel icons. This file is sent to browsers, so never put secrets in it.

### 4. First run (local test)

```sh
node server/bridge.mjs --port 8796
```

The first start creates **`data/config.json`** with safe defaults: strict link blocking on, slur filters off. Set `"murmur"` to your server, e.g. `"127.0.0.1:64738"`. Open http://localhost:8796, pick a nickname and connect. The config reloads automatically when you save it.

> If Murmur only listens on a LAN address, point `murmur` at that address, e.g. `"192.168.1.10:64738"`.

### 5. Put it behind HTTPS

The bridge listens on 127.0.0.1 only. Publish it with **one** of the options below, then add your public origin (e.g. `"https://mumble.example.com"`) to `origins` in `data/config.json`.

**Caddy** (gets certificates automatically):
```
mumble.example.com {
    reverse_proxy 127.0.0.1:8796 {
        header_up X-Real-IP {remote_host}
    }
}
```
Run the bridge with `--trust-proxy` and set `"clientIpHeader": "x-real-ip"`.

**nginx:**
```nginx
server {
    listen 443 ssl http2;
    server_name mumble.example.com;
    # ssl_certificate ... ; ssl_certificate_key ... ;
    location / {
        proxy_pass http://127.0.0.1:8796;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 3600s;
    }
}
```
Run the bridge with `--trust-proxy` and set `"clientIpHeader": "x-real-ip"`.

**Cloudflare Tunnel** (no open ports):
```sh
cloudflared tunnel login
cloudflared tunnel create mumble-web
cloudflared tunnel route dns mumble-web mumble.example.com
cloudflared tunnel run --url http://127.0.0.1:8796 mumble-web
```
Run the bridge with `--trust-proxy`. The defaults (`cf-connecting-ip`, `cf-ipcountry`) already match Cloudflare.

> Only use `--trust-proxy` when the proxy runs on the same machine. The bridge trusts the header only from 127.0.0.1/::1, and for `x-forwarded-for` it uses the rightmost entry, the one your proxy added.

### 6. Keep it running

With pm2: `cp ecosystem.config.example.cjs ecosystem.config.cjs`, adjust it, then `pm2 start ecosystem.config.cjs && pm2 save`. A systemd unit running `node server/bridge.mjs --trust-proxy` from this folder works just as well. Run it as an unprivileged user that can write only `data/`.

### 7. Recommended: per-user addresses (so Mumble bans work)

Without this, Murmur sees every web user as the bridge's IP. A ban on one would ban them all, and Murmur's autoban counts them together; the bridge then caps itself at 7 new connections per 2 minutes to avoid that.

1. Make Murmur also listen on loopback. In `mumble-server.ini`, set `host=<your existing address> 127.0.0.1`, or leave `host=` empty to listen on all addresses. Restart Murmur.
2. In `data/config.json` set `"murmur": "127.0.0.1:64738"` and `"perUserAddresses": true`.

Each visitor (an IPv4 address or an IPv6 /64) now connects from a stable address in 127.100.0.0/16. Right-click → Ban, the ban list, User Information and autoban all work per person. To see who an address is:

```sh
node server/whois.mjs 127.100.0.5      # -> real IP and their joins
node server/whois.mjs 203.0.113.7      # -> their Murmur-side address
node server/whois.mjs SomeNick         # -> joins under that nickname
node server/whois.mjs --blocked 20     # -> recent blocked nicknames/messages
```

On Linux, binding to 127.100.x.y works out of the box (the whole 127.0.0.0/8 is local). On Windows it works too. On macOS, add the loopback aliases first (`sudo ifconfig lo0 alias 127.100.0.1` and so on) or leave this off.

### 8. Optional: pin Murmur's certificate

If Murmur isn't on the same machine, pin its self-signed certificate:
```sh
openssl s_client -connect 127.0.0.1:64738 </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256
```
Put the `AB:CD:...` value in `"murmurCertSha256"`.

## Settings reference (`data/config.json`)

The file reloads within about 3 s of saving. Connected browsers get chat-policy changes straight away.

| Key | Default | Meaning |
|---|---|---|
| `murmur` | `127.0.0.1:64738` | Murmur address. |
| `murmurCertSha256` | `""` | Optional certificate pin. |
| `perUserAddresses` | `false` | See step 7. |
| `allowPrivateMessages` | `true` | Set to false in data/config.json to block sending and receiving user-to-user messages through the bridge. Channel chat, server notices and profile viewing remain available. Changes apply to connected clients on reload. |
| `allowTextMessages` | `true` | `false` stops browser users sending chat. They can still read. |
| `filters.nicknameSlurs` | `false` | Strict slur filter for nicknames. It catches look-alike letters, leetspeak, separators, stretched letters and reversed text. |
| `filters.nicknameLinks` | `true` | Rejects nicknames that look like web addresses. |
| `filters.messageLinks` | `true` | Strict link filter for chat. It also catches disguised links like `example dot com`, `e x a m p l e . c o m`, `hxxp` and unicode dots. |
| `filters.messageSlurs` | `false` | Slur filter for chat. Short terms only match whole words. |
| `bannedIps` | `[]` | Real IPs or CIDR ranges, IPv4 or IPv6, e.g. `"203.0.113.0/24"`. |
| `blockedCountries` | `[]` | ISO country codes, e.g. `["XX"]`. Uses IP-range lists downloaded to `data/geo/` from ipdeny.com, plus the proxy's country header if present. |
| `geoAutoUpdate` | `true` | Refresh the country lists weekly. |
| `clientIpHeader` / `countryHeader` | `cf-connecting-ip` / `cf-ipcountry` | Proxy headers, trusted only with `--trust-proxy` from loopback. |
| `origins` | localhost | Pages allowed to open the WebSocket. Add your public URL. |
| `logJoins` / `logBlocked` | `true` | Write `data/joins.log` and `data/moderation.log` (JSON lines, including IPs). |
| `maxSessions`, `maxSessionsPerIp` | `100`, `3` | Session caps. IPv6 is counted per /64. |
| `connectsPerWindow`, `connectsPerIpPerWindow`, `connectWindowSec` | auto, `8`, `120` | Connection rate limits that keep Murmur's autoban from firing. |
| `textBurst`, `textPerSec`, `voicePacketsPerSec` | `5`, `1`, `120` | Per-session message rate limits. |
| `statusSource` / `statusOrigins` | `""` / `[]` | Optional public `/status.json` (channels with user names and mute/deafen flags) for website widgets. Set `"gtmurmur:host:port"` to read a [modern-gtmurmur](https://github.com/AgitationSkeleton/modern-gtmurmur) service; it respects that service's public-channel and show-users settings and never includes IPs. Cached for 10 s. List the websites allowed to read it cross-origin. |

The default moderation terms are bundled in `server/filters/moderation.gz` so they do not appear in ordinary source views. Compression is reversible. To replace the defaults, create an untracked `server/filters/slurs.txt` with one term per line and optional `#` comments. An empty override disables all term matches. Remove the override to restore the defaults. Keep ordinary word exceptions in `server/filters/allow.txt`. Save the bridge config or restart the bridge to reload lists.

Even with every filter off, browser users can only send **plain text**. HTML, images, comments and admin actions from browsers are dropped by the bridge.

## Skinning

`public/style.css` starts with colour variables, `public/themes.css` holds the additional palettes, and the page uses no external assets. To use your own background, logo or channel icons, put images in `public/` (any folder; `.png`, `.jpg`, `.webp` or `.svg`), reference them from the CSS or `config.js`, and restart the bridge. It serves only the files it finds at startup.

## Privacy

The bridge logs IP addresses and nicknames of joining web users, and the text of blocked messages, in `data/`. Tell your users, restrict access to that folder, and set a retention period that suits your jurisdiction. Speech uses on-device voices only. Local mute and volume never leave the browser.

## Development

- `npm test` runs the unit tests: static-file allowlist, path traversal, voice and protobuf fuzzing, filters and IP ranges.
- `server/bridge.mjs` is the bridge, `server/filters.mjs` the filters, `server/iprange.mjs` the CIDR sets and `server/static-assets.mjs` the static file server.
- `public/` holds the client: `proto.js` (protocol), `audio.js` (WebCodecs), `app.js` (UI), `listening.js` (local volume and speech) and `underwater.js` (background).

## Licence

GPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
