// Site settings for your deployment. This file is served to browsers: no secrets.
export const SITE = {
  bliss: false, // Set true after adding public/bliss.jpg.
  messageSounds: {}, // e.g. { chime: 'Chime' } for public/sounds/chime.wav
  sam: false, // Software Automatic Mouth (local WebAssembly)
  vox: false, // Install the optional runtime first. See README.
  xpVoices: [], // e.g. ['Sam', 'Mike', 'Mary'] after placing your own voice files in public/xpvoices/ (see tools/xpvoice/README.md)
  adminUserIds: [], // Additional registered IDs to label as admins. Display only.
  title: 'Mumble Web',
  serverName: 'My Mumble Server',
  serverAddress: 'mumble.example.com:64738',   // shown to users; '' hides it
  serverLabel: 'mumble.example.com',            // "Connecting to server ..."
  desktopUrl: 'mumble://mumble.example.com:64738/?version=1.2.0',   // '' hides desktop links
  homeUrl: '', homeLabel: '',                   // optional Help-menu link to your website
  release: 'Mumble Web 1.1',                    // client name Murmur shows admins
  // optional: channel name (lowercase) -> icon shown after the name, e.g. { red: 'icons/red.png' }
  channelIcons: {},
};
