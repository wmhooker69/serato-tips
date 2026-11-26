// Local development server: serves the static pages and the API.
// Ratings, comments and client selections are stored in data/db.json
// (or in Upstash Redis if its environment variables are set).
// No dependencies, run with:  npm start   (then open http://localhost:3000)
//
// On Vercel this file is not used (and is listed in .vercelignore): the pages are
// served as static files and the API runs from the functions in /api, which share
// the logic in lib/api.js. It's deliberately not named server.js, because Vercel
// would detect that name and route the whole site through it.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleApi, MAX_BODY_BYTES, getStore } = require('./lib/api');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/* ---------- static files (only the public site, never data/, lib/ or dev-server.js) ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};
const PUBLIC_PAGES = ['/index.html', '/projects.html', '/contact.html'];
const PUBLIC_DIRS = ['/css/', '/js/', '/images/'];

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  const allowed = PUBLIC_PAGES.includes(pathname) || PUBLIC_DIRS.some(d => pathname.startsWith(d));
  const filePath = path.join(ROOT, path.normalize(pathname));
  if (!allowed || !filePath.startsWith(ROOT + path.sep) || !MIME[path.extname(filePath).toLowerCase()]) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

/* ---------- server ---------- */
const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad URL');
  }

  if (pathname.startsWith('/api/')) {
    let body = {};
    if (req.method === 'POST') {
      try {
        body = await readJson(req);
      } catch (err) {
        res.writeHead(err.status || 400, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }
    const result = await handleApi({ method: req.method, pathname, body, ip: req.socket.remoteAddress });
    res.writeHead(result.status, result.headers);
    return res.end(result.json === null ? undefined : JSON.stringify(result.json));
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    return res.end();
  }
  serveStatic(req, res, pathname);
});

server.listen(PORT, () => {
  console.log(`Serato Tips running at http://localhost:${PORT}`);
  console.log(`Data stored in ${getStore().description}`);
});
