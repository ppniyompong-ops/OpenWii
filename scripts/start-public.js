'use strict';

// Start OpenWii behind a public HTTPS tunnel. Pass the tunnel's public URL so
// the launcher QR code points controllers back to the same public hostname.
const publicUrl = process.argv[2];
if (!publicUrl) {
  console.error('Usage: node scripts/start-public.js https://your-tunnel.example');
  process.exit(1);
}

process.env.HTTP = '1';
process.env.NO_OPEN = '1';
process.env.PUBLIC_URL = publicUrl;
require('../server');
