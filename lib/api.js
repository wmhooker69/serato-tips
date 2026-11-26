// Shared API logic for ratings, comments, client selections and record pool ratings.
// Used by dev-server.js (local, JSON file storage) and the Vercel functions in /api
// (Upstash Redis storage). Storage is picked automatically from the environment.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_WORDS = 300;
const MAX_COMMENT_CHARS = 3000;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PICKS = 500;
const MAX_REVIEWS_PER_ITEM = 500;
const RATE_LIMIT_PER_MINUTE = 20;
const EQUIPMENT_IDS = ['eq-flx4', 'eq-raneone', 'eq-raneperformer', 'eq-mixon', 'eq-headphones'];
const POOL_IDS = ['pool-bpm', 'pool-djcity', 'pool-zipdj', 'pool-clubkillers'];
const PICK_TYPES = ['Controller', 'Mixer', 'Turntable', 'Headphones', 'Speakers', 'Other'];

// Lets the pages talk to the API even when opened from a file or another dev server.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = message => new HttpError(400, message);

/* =====================================================================
   Storage option 1: JSON file (local development with `npm start`)
   ===================================================================== */
function createFileStore(dataDir) {
  const dbFile = path.join(dataDir, 'db.json');
  const empty = () => ({ reviews: {}, picks: [], poolRatings: {} });

  let db;
  try {
    db = { ...empty(), ...JSON.parse(fs.readFileSync(dbFile, 'utf8')) };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not read database, starting empty:', err.message);
    db = empty();
  }

  const save = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${dbFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, dbFile); // atomic replace so a crash never leaves a half-written file
  };

  const hits = new Map();

  return {
    description: `JSON file at ${dbFile}`,
    async getData() { return db; },
    async pickExists(id) { return db.picks.some(p => p.id === id); },
    async pickCount() { return db.picks.length; },
    async addReview(itemId, review) {
      const list = (db.reviews[itemId] ||= []);
      list.unshift(review);
      list.length = Math.min(list.length, MAX_REVIEWS_PER_ITEM);
      save();
    },
    async addPick(pick, firstReview) {
      db.picks.push(pick);
      db.reviews[pick.id] = [firstReview];
      save();
    },
    async addPoolRating(poolId, rating) {
      (db.poolRatings[poolId] ||= []).push(rating);
      save();
    },
    async hit(ip) {
      const now = Date.now();
      const recent = (hits.get(ip) || []).filter(t => now - t < 60_000);
      recent.push(now);
      hits.set(ip, recent);
      return recent.length;
    }
  };
}

/* =====================================================================
   Storage option 2: Upstash Redis over its REST API (Vercel)
   Uses lists so simultaneous submissions never overwrite each other.
   ===================================================================== */
function createRedisStore({ url, token }) {
  async function pipeline(commands) {
    const res = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands)
    });
    if (!res.ok) throw new Error(`Redis request failed (${res.status})`);
    const results = await res.json();
    for (const r of results) if (r.error) throw new Error(`Redis error: ${r.error}`);
    return results.map(r => r.result);
  }

  const key = {
    reviews: id => `serato:reviews:${id}`,
    pool: id => `serato:pool:${id}`,
    picks: 'serato:picks',
    pickIds: 'serato:pick-ids',
    rate: (ip, minute) => `serato:rate:${ip}:${minute}`
  };

  return {
    description: 'Upstash Redis',
    async getData() {
      const [rawPicks] = await pipeline([['LRANGE', key.picks, 0, -1]]);
      const picks = rawPicks.map(p => JSON.parse(p));
      const itemIds = [...EQUIPMENT_IDS, ...picks.map(p => p.id)];
      const lists = await pipeline([
        ...itemIds.map(id => ['LRANGE', key.reviews(id), 0, -1]),
        ...POOL_IDS.map(id => ['LRANGE', key.pool(id), 0, -1])
      ]);
      const reviews = {};
      itemIds.forEach((id, i) => { if (lists[i].length) reviews[id] = lists[i].map(r => JSON.parse(r)); });
      const poolRatings = {};
      POOL_IDS.forEach((id, i) => {
        const list = lists[itemIds.length + i];
        if (list.length) poolRatings[id] = list.map(Number);
      });
      return { reviews, picks, poolRatings };
    },
    async pickExists(id) {
      const [isMember] = await pipeline([['SISMEMBER', key.pickIds, id]]);
      return isMember === 1;
    },
    async pickCount() {
      const [count] = await pipeline([['SCARD', key.pickIds]]);
      return count;
    },
    async addReview(itemId, review) {
      await pipeline([
        ['LPUSH', key.reviews(itemId), JSON.stringify(review)],
        ['LTRIM', key.reviews(itemId), 0, MAX_REVIEWS_PER_ITEM - 1]
      ]);
    },
    async addPick(pick, firstReview) {
      await pipeline([
        ['RPUSH', key.picks, JSON.stringify(pick)],
        ['SADD', key.pickIds, pick.id],
        ['LPUSH', key.reviews(pick.id), JSON.stringify(firstReview)]
      ]);
    },
    async addPoolRating(poolId, rating) {
      await pipeline([['RPUSH', key.pool(poolId), rating]]);
    },
    async hit(ip) {
      const k = key.rate(ip, Math.floor(Date.now() / 60_000));
      const [count] = await pipeline([['INCR', k], ['EXPIRE', k, 60]]);
      return count;
    }
  };
}

/* ---------- pick the storage for this environment ---------- */
let store;
function getStore() {
  if (store) return store;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    store = createRedisStore({ url: url.replace(/\/+$/, ''), token });
  } else if (process.env.VERCEL) {
    // Vercel's filesystem is read-only and resets, so a JSON file can't work there.
    throw new HttpError(503, 'Storage is not set up yet: connect an Upstash Redis database to this Vercel project.');
  } else {
    store = createFileStore(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
  }
  return store;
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

/* ---------- the API itself ---------- */
async function routeApi({ method, pathname, body, ip }) {
  const db = getStore();

  if (pathname === '/api/data') {
    if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
    return { status: 200, json: await db.getData() };
  }

  if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if ((await db.hit(ip || 'unknown')) > RATE_LIMIT_PER_MINUTE) {
    throw new HttpError(429, 'Too many submissions. Please wait a minute and try again.');
  }
  body = body && typeof body === 'object' ? body : {};

  // Rating and/or comment on an equipment card or client pick
  if (pathname === '/api/reviews') {
    const itemId = str(body.itemId);
    const text = str(body.text);
    const rating = body.rating === 0 || body.rating == null ? 0 : body.rating;
    if (!EQUIPMENT_IDS.includes(itemId) && !(itemId.startsWith('pick-') && (await db.pickExists(itemId)))) {
      throw bad('Unknown equipment item.');
    }
    if (rating !== 0 && !isRating(rating)) throw bad('Rating must be 1 to 5 stars.');
    if (!rating && !text) throw bad('Add a rating or a comment.');
    if (countWords(text) > MAX_WORDS || text.length > MAX_COMMENT_CHARS) {
      throw bad(`Comments are limited to ${MAX_WORDS} words.`);
    }
    await db.addReview(itemId, { rating, text, date: Date.now() });
    return { status: 201, json: await db.getData() };
  }

  // New client selection (its submitter's rating becomes the first review)
  if (pathname === '/api/picks') {
    const name = str(body.name);
    const type = str(body.type);
    const description = str(body.description);
    const linkRaw = str(body.link);
    const link = linkRaw ? safeUrl(linkRaw) : '';
    if (name.length < 2 || name.length > 80) throw bad('Equipment name must be 2–80 characters.');
    if (!PICK_TYPES.includes(type)) throw bad('Choose a valid equipment type.');
    if (description.length > 300) throw bad('Description is limited to 300 characters.');
    if (linkRaw && !link) throw bad('Link must start with http:// or https://');
    if (!isRating(body.rating)) throw bad('Please choose a rating.');
    if ((await db.pickCount()) >= MAX_PICKS) throw bad('The client selection list is full.');

    const id = `pick-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    await db.addPick({ id, name, type, description, link, date: now }, { rating: body.rating, text: '', date: now });
    return { status: 201, json: { id, data: await db.getData() } };
  }

  // Record pool star rating:  /api/pools/<poolId>/ratings
  const poolMatch = pathname.match(/^\/api\/pools\/([\w-]+)\/ratings$/);
  if (poolMatch) {
    const poolId = poolMatch[1];
    if (!POOL_IDS.includes(poolId)) throw bad('Unknown record pool.');
    if (!isRating(body.rating)) throw bad('Rating must be 1 to 5 stars.');
    await db.addPoolRating(poolId, body.rating);
    return { status: 201, json: await db.getData() };
  }

  throw new HttpError(404, 'Not found');
}

/** Runs the API and always returns { status, headers, json } — never throws. */
async function handleApi(request) {
  const headers = { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return { status: 204, headers: CORS_HEADERS, json: null };
  try {
    const { status, json } = await routeApi(request);
    return { status, headers, json };
  } catch (err) {
    if (!err.status) console.error(err);
    return { status: err.status || 500, headers, json: { error: err.status ? err.message : 'Server error' } };
  }
}

module.exports = { handleApi, HttpError, MAX_BODY_BYTES, getStore };
