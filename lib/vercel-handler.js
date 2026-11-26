// Adapter that runs the shared API inside a Vercel serverless function.
const { handleApi, MAX_BODY_BYTES } = require('./api');

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) reject(Object.assign(new Error('Request too large'), { status: 413 }));
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function parseBody(req) {
  if (req.method !== 'POST') return {};
  // Vercel may already have parsed the JSON body for us.
  let raw;
  try {
    raw = req.body;
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
  if (raw === undefined) raw = await readRawBody(req);
  if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
  if (typeof raw === 'string') {
    if (raw.length > MAX_BODY_BYTES) throw Object.assign(new Error('Request too large'), { status: 413 });
    try { return JSON.parse(raw || '{}'); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
  }
  if (JSON.stringify(raw ?? {}).length > MAX_BODY_BYTES) throw Object.assign(new Error('Request too large'), { status: 413 });
  return raw ?? {};
}

module.exports = async function vercelHandler(req, res) {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();

  let result;
  try {
    result = await handleApi({ method: req.method, pathname, body: await parseBody(req), ip });
  } catch (err) {
    result = {
      status: err.status || 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      json: { error: err.message }
    };
  }

  res.writeHead(result.status, result.headers);
  res.end(result.json === null ? undefined : JSON.stringify(result.json));
};
