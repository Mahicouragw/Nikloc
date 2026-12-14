// ============================================================================
// scripts/serve.mjs — Minimal static server for local web development.
// ----------------------------------------------------------------------------
// Serves the www/ folder so you can test the UI in a desktop browser before
// wrapping it with Capacitor. Run: `npm run serve` (default port 5173).
// ============================================================================

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, extname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const wwwDir = resolve(__dirname, '..', 'www');
const port = process.env.PORT || 5173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = createServer(async (req, res) => {
  try {
    let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath === '/') urlPath = '/index.html';
    let filePath = join(wwwDir, urlPath);

    // Prevent path traversal.
    if (!filePath.startsWith(wwwDir)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    let info = null;
    try { info = await stat(filePath); } catch {}
    if (info && info.isDirectory()) {
      filePath = join(filePath, 'index.html');
    }

    const data = await readFile(filePath);
    const type = MIME[extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
});

server.listen(port, () => {
  console.log(`Nikloc web preview running at http://localhost:${port}`);
});
