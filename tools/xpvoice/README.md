# xpvoice.wasm

Microsoft Sam, Mike and Mary (the Windows XP SAPI 5 voices) running in the browser.

- **Engine:** [KamiKitsune420/ms-sam-mike-mary-decomp](https://github.com/KamiKitsune420/ms-sam-mike-mary-decomp), commit `cf1122c6a4b6ad86cb1272690305c71449a17966`, MIT (see `LICENSE-ms-sam-mike-mary-decomp.txt`). It's a portable C reconstruction of `spttseng.dll`; no Microsoft code. It's built unmodified with [`xpvoice_wasm.c`](xpvoice_wasm.c) (a small wrapper that takes the voice data from memory and renders plain text to PCM) using zig 0.17.1:
  `python build_xpvoice_wasm.py <decomp-checkout> <zig.exe> ../../public/xpvoice.wasm`
- **Voice data (not in git):** the original Microsoft files in `public/xpvoices/`: `Sam.spd`, `Sam.sdf`, `Mike.spd`, `Mike.sdf`, `Mary.spd`, `Mary.sdf`, `LTTS1033.LXA` and `r1033tts.LXA`. They were extracted from the Windows XP voices package, and on 2027-01-01 every one was verified byte-identical (SHA-256), or listed in a Microsoft-signed catalog, against Microsoft-signed Speech SDK 5.1 and Windows Server 2003 service-pack copies. They remain Microsoft's property.
- **Runtime:** `public/xpvoice-worker.js` loads the wasm and the data on first use. It runs in the visitor's browser under a wasm-only CSP. The server only serves static files.
