// Serato Tips site server: serves the static pages and stores ratings,
// comments and client selections in data/db.json so every visitor shares them.
// No dependencies, run with:  node server.js   (then open http://localhost:3000)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const MAX_WORDS = 300;
const MAX_COMMENT_CHARS = 3000;
const MAX_BODY_BYTES = 16 * 1024;
const EQUIPMENT_IDS = ['eq-flx4', 'eq-raneone', 'eq-raneperformer', 'eq-mixon', 'eq-headphones'];
const POOL_IDS = ['pool-bpm', 'pool-djcity', 'pool-zipdj', 'pool-clubkillers'];
const PICK_TYPES = ['Controller', 'Mixer', 'Turntable', 'Headphones', 'Speakers', 'Other'];

/* ---------- storage ---------- */
function emptyDb() {
  return { reviews: {}, picks: [], poolRatings: {} };
}

function loadDb() {
  try {
    return { ...emptyDb(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not read database, starting empty:', err.message);
    return emptyDb();
  }
}

let db = loadDb();

function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE); // atomic replace so a crash never leaves a half-written file
}

/* ---------- validation helpers ---------- */
const countWords = s => (s.trim() ? s.trim().split(/\s+/).length : 0);
const isRating = n => Number.isInteger(n) && n >= 1 && n <= 5;
const str = v => (typeof v === 'string' ? v.trim() : '');

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function isReviewable(id) {
  return EQUIPMENT_IDS.includes(id) || db.picks.some(p => p.id === id);
}

/* ---------- simple per-IP rate limit for writes ---------- */
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 20; // max 20 submissions per minute per visitor
}

/* ---------- HTTP helpers ---------- */
// Lets the pages talk to the API even when opened from a file or another dev server.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function sendJson(res, status, body) {
  res.writeHead(status, { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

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

class BadRequest extends Error {
  constructor(message) { super(message); this.status = 400; }
}

/* ---------- API ---------- */
async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/data') {
    return sendJson(res, 200, db);
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  if (rateLimited(req.socket.remoteAddress)) {
    return sendJson(res, 429, { error: 'Too many submissions. Please wait a minute and try again.' });
  }

  const body = await readJson(req);

  // Rating and/or comment on an equipment card or client pick
  if (pathname === '/api/reviews') {
    const itemId = str(body.itemId);
    const text = str(body.text);
    const rating = body.rating === 0 || body.rating == null ? 0 : body.rating;
    if (!isReviewable(itemId)) throw new BadRequest('Unknown equipment item.');
    if (rating !== 0 && !isRating(rating)) throw new BadRequest('Rating must be 1 to 5 stars.');
    if (!rating && !text) throw new BadRequest('Add a rating or a comment.');
    if (countWords(text) > MAX_WORDS || text.length > MAX_COMMENT_CHARS) {
      throw new BadRequest(`Comments are limited to ${MAX_WORDS} words.`);
    }
    (db.reviews[itemId] ||= []).unshift({ rating, text, date: Date.now() });
    saveDb();
    return sendJson(res, 201, db);
  }

  // New client selection (its submitter's rating becomes the first review)
  if (pathname === '/api/picks') {
    const name = str(body.name);
    const type = str(body.type);
    const description = str(body.description);
    const linkRaw = str(body.link);
    const link = linkRaw ? safeUrl(linkRaw) : '';
    if (name.length < 2 || name.length > 80) throw new BadRequest('Equipment name must be 2–80 characters.');
    if (!PICK_TYPES.includes(type)) throw new BadRequest('Choose a valid equipment type.');
    if (description.length > 300) throw new BadRequest('Description is limited to 300 characters.');
    if (linkRaw && !link) throw new BadRequest('Link must start with http:// or https://');
    if (!isRating(body.rating)) throw new BadRequest('Please choose a rating.');
    if (db.picks.length >= 500) throw new BadRequest('The client selection list is full.');

    const id = `pick-${crypto.randomUUID().slice(0, 8)}`;
    db.picks.push({ id, name, type, description, link, date: Date.now() });
    db.reviews[id] = [{ rating: body.rating, text: '', date: Date.now() }];
    saveDb();
    return sendJson(res, 201, { id, data: db });
  }

  // Record pool star rating:  /api/pools/<poolId>/ratings
  const poolMatch = pathname.match(/^\/api\/pools\/([\w-]+)\/ratings$/);
  if (poolMatch) {
    const poolId = poolMatch[1];
    if (!POOL_IDS.includes(poolId)) throw new BadRequest('Unknown record pool.');
    if (!isRating(body.rating)) throw new BadRequest('Rating must be 1 to 5 stars.');
    (db.poolRatings[poolId] ||= []).push(body.rating);
    saveDb();
    return sendJson(res, 201, db);
  }

  return sendJson(res, 404, { error: 'Not found' });
}

/* ---------- static files (only the public site, never data/ or server.js) ---------- */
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
    return sendJson(res, 400, { error: 'Bad URL' });
  }

  if (pathname.startsWith('/api/')) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      return res.end();
    }
    try {
      await handleApi(req, res, pathname);
    } catch (err) {
      if (!err.status) console.error(err);
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    return res.end();
  }
  serveStatic(req, res, pathname);
});

server.listen(PORT, () => {
  console.log(`Serato Tips running at http://localhost:${PORT}`);
  console.log(`Data stored in ${DB_FILE}`);
});
