// Example pm2 setup. Copy to ecosystem.config.cjs, adjust, then: pm2 start ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [
    {
      name: 'mumble-web',
      script: 'server/bridge.mjs',
      cwd: __dirname,
      // --trust-proxy only if a reverse proxy / tunnel on this machine sets the client-IP header
      args: ['--host', '127.0.0.1', '--port', '8796', '--trust-proxy'],
      windowsHide: true,
      max_memory_restart: '300M',
    },
    // Optional: Cloudflare Tunnel instead of a reverse proxy (see README)
    // {
    //   name: 'mumble-web-tunnel',
    //   script: 'cloudflared',
    //   interpreter: 'none',
    //   args: ['tunnel', 'run', '--url', 'http://127.0.0.1:8796', 'mumble-web'],
    // },
  ],
};
