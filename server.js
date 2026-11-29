// SOLVERA Full-Stack Local & Self-Hosted Node Server
// Serves public static allowlist + real persisted API endpoints (/api/reviews, /api/admin-api, /api/submit-inquiry).
// Stores database records safely in server-only ./data/solvera.db.json (never publicly accessible).

const http = require('http');
const fs = require('fs');
const path = require('path');

// Lightweight zero-dependency .env loader (does not overwrite existing env vars)
(function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (process.env[k] === undefined) process.env[k] = v;
    }
  } catch {}
})();

const {
  COOKIE_NAME,
  parseCookies,
  signSession,
  verifySession,
  verifyPassword,
  makeCookieHeader,
  clearCookieHeader
} = require('./netlify/functions/lib/auth');
const {
  sanitizeText,
  parseReviewSubmission,
  buildPublicReviewFeed,
  isGoogleBusinessConfigured,
  fetchGoogleBusinessReviews
} = require('./netlify/functions/lib/reviews-core');
const {
  buildInquiryRecord,
  enrichAndNotifyInquiry
} = require('./netlify/functions/lib/inquiry-core');

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const DB_FILE = path.join(DATA_DIR, 'solvera.db.json');

const PUBLIC_FILES = {
  '/': { file: 'index.html', mime: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', mime: 'text/html; charset=utf-8' },
  '/privacy.html': { file: 'privacy.html', mime: 'text/html; charset=utf-8' },
  '/terms.html': { file: 'terms.html', mime: 'text/html; charset=utf-8' },
  '/404.html': { file: '404.html', mime: 'text/html; charset=utf-8' },
  '/admin.html': { file: 'admin.html', mime: 'text/html; charset=utf-8' },
  '/robots.txt': { file: 'robots.txt', mime: 'text/plain; charset=utf-8' },
  '/sitemap.xml': { file: 'sitemap.xml', mime: 'application/xml; charset=utf-8' }
};

const VALID_INQUIRY_STATUSES = ['New', 'Reviewing', 'Discovery', 'Proposal', 'In Progress', 'Completed'];
const VALID_REVIEW_STATUSES = ['pending_approval', 'approved', 'rejected', 'archived'];
const reviewRateMap = new Map();
const inquiryRateMap = new Map();
const loginFailureMap = new Map();

function pruneTimestampMap(map, maxAgeMs) {
  if (map.size <= 500) return;
  const now = Date.now();
  for (const [k, ts] of map) {
    const t = typeof ts === 'number' ? ts : ts?.windowStart || 0;
    if (now - t > maxAgeMs) map.delete(k);
  }
}

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ reviews: [], inquiries: [] }, null, 2));
  }
}

function readDb() {
  ensureDb();
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return {
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
      inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : []
    };
  } catch {
    return { reviews: [], inquiries: [] };
  }
}

function writeDb(db) {
  ensureDb();
  const tmp = `${DB_FILE}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes = 128000) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const xRealIp = String(req.headers['x-real-ip'] || '').trim();
  const xFwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = xRealIp || xFwd || req.socket?.remoteAddress || 'unknown';
  const sessionSecret = process.env.SESSION_SECRET;
  const authConfigured = Boolean(process.env.ADMIN_PASSWORD_HASH && sessionSecret);

  if (pathname === '/api/reviews') {
    if (req.method === 'GET') {
      const db = readDb();
      const extResult = await fetchGoogleBusinessReviews();
      const eligible = buildPublicReviewFeed(db.reviews, extResult.reviews);
      return sendJson(res, 200, {
        reviews: eligible,
        sources: {
          websiteStorageConfigured: true,
          googleBusinessConfigured: extResult.configured
        }
      });
    }

    if (req.method === 'POST') {
      const now = Date.now();
      const prev = reviewRateMap.get(ip) || 0;
      if (now - prev < 4000) {
        return sendJson(res, 429, { error: 'Please wait a moment before submitting another review.' });
      }
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      const parsed = parseReviewSubmission(body, ip);
      if (parsed.error) return sendJson(res, 400, { error: parsed.error });

      const db = readDb();
      db.reviews.unshift(parsed.record);
      db.reviews = db.reviews.slice(0, 500);
      writeDb(db);
      reviewRateMap.set(ip, now);
      pruneTimestampMap(reviewRateMap, 60 * 1000);
      return sendJson(res, 201, { ok: true, id: parsed.record.id, status: parsed.record.status });
    }
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  if (pathname === '/api/submit-inquiry' && req.method === 'POST') {
    const now = Date.now();
    const prev = inquiryRateMap.get(ip) || 0;
    if (now - prev < 4000) {
      return sendJson(res, 429, { error: 'Please wait before submitting again.' });
    }
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    if (body._hp) return sendJson(res, 400, { error: 'Spam check triggered' });

    const inquiry = buildInquiryRecord(body);

    if (!inquiry.fullName || !inquiry.businessName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email) || !inquiry.mainProblem) {
      return sendJson(res, 400, { error: 'Missing required valid fields.' });
    }

    const { aiStatus, emailDelivered, clientConfirmed } = await enrichAndNotifyInquiry(inquiry);

    const db = readDb();
    db.inquiries.unshift(inquiry);
    db.inquiries = db.inquiries.slice(0, 500);
    writeDb(db);
    inquiryRateMap.set(ip, now);
    pruneTimestampMap(inquiryRateMap, 60 * 1000);

    return sendJson(res, 200, {
      ok: true,
      id: inquiry.id,
      savedToDb: true,
      emailDelivered,
      clientConfirmed,
      aiStatus
    });
  }

  if (pathname === '/api/admin-api') {
    const action = urlObj.searchParams.get('action') || '';
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);

    if (action === 'health') {
      return sendJson(res, 200, {
        authConfigured,
        storeConfigured: true,
        googleBusinessConfigured: isGoogleBusinessConfigured(),
        aiConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY),
        emailConfigured: Boolean(process.env.RESEND_API_KEY)
      });
    }

    if (!authConfigured) {
      return sendJson(res, 503, {
        error: 'Server admin credentials are not configured (set ADMIN_PASSWORD_HASH and SESSION_SECRET environment variables).'
      });
    }

    let body = {};
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }

    if (req.method === 'POST' && action === 'login') {
      const now = Date.now();
      const loginState = loginFailureMap.get(ip);
      if (loginState && now - loginState.windowStart < 5 * 60 * 1000 && loginState.count >= 10) {
        return sendJson(res, 429, { error: 'Too many failed login attempts. Please try again in a few minutes.' });
      }
      if (!verifyPassword(body.password)) {
        const nextState = loginState && now - loginState.windowStart < 5 * 60 * 1000
          ? { windowStart: loginState.windowStart, count: loginState.count + 1 }
          : { windowStart: now, count: 1 };
        loginFailureMap.set(ip, nextState);
        pruneTimestampMap(loginFailureMap, 5 * 60 * 1000);
        return sendJson(res, 401, { error: 'Invalid credentials.' });
      }
      loginFailureMap.delete(ip);
      const token = signSession({ role: 'admin', exp: now + 12 * 3600 * 1000 }, sessionSecret);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': makeCookieHeader(token, 43200, isHttps) });
    }

    if (req.method === 'POST' && action === 'logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader(isHttps) });
    }

    const cookies = parseCookies(req.headers.cookie || '');
    const session = verifySession(cookies[COOKIE_NAME], sessionSecret);
    if (!session || session.role !== 'admin') {
      return sendJson(res, 401, { error: 'Authentication required.' });
    }

    const db = readDb();

    if (req.method === 'GET' && action === 'dashboard') {
      const stats = {
        totalInquiries: db.inquiries.length,
        newInquiries: db.inquiries.filter(i => i.status === 'New').length,
        inProgressProjects: db.inquiries.filter(i => i.status === 'In Progress').length,
        completedProjects: db.inquiries.filter(i => i.status === 'Completed').length,
        totalReviews: db.reviews.length,
        pendingReviews: db.reviews.filter(r => r.status === 'pending_approval').length,
        approvedEligibleReviews: db.reviews.filter(r => r.status === 'approved' && (r.stars === 4 || r.stars === 5)).length
      };
      return sendJson(res, 200, { stats, inquiries: db.inquiries, reviews: db.reviews });
    }

    if (req.method === 'PATCH' && action === 'inquiry') {
      const { id, status, internalNotes } = body;
      if (!id) return sendJson(res, 400, { error: 'Inquiry id required' });
      if (status && !VALID_INQUIRY_STATUSES.includes(status)) return sendJson(res, 400, { error: 'Invalid status' });
      const item = db.inquiries.find(i => i.id === id);
      if (!item) return sendJson(res, 404, { error: 'Not found' });
      if (status) item.status = status;
      if (typeof internalNotes === 'string') item.internalNotes = sanitizeText(internalNotes, 1000);
      writeDb(db);
      return sendJson(res, 200, { ok: true, item });
    }

    if (req.method === 'PATCH' && action === 'review') {
      const { id, status } = body;
      if (!id || !VALID_REVIEW_STATUSES.includes(status)) {
        return sendJson(res, 400, { error: 'Valid review id and status required' });
      }
      const item = db.reviews.find(r => r.id === id);
      if (!item) return sendJson(res, 404, { error: 'Review not found' });
      item.status = status;
      item.moderatedAt = new Date().toISOString();
      writeDb(db);
      return sendJson(res, 200, { ok: true, item });
    }

    if ((req.method === 'DELETE' || req.method === 'POST') && action === 'delete_review') {
      const id = body.id || urlObj.searchParams.get('id');
      if (!id) return sendJson(res, 400, { error: 'Review id required' });
      const prevLen = db.reviews.length;
      db.reviews = db.reviews.filter(r => r.id !== id);
      if (db.reviews.length === prevLen) return sendJson(res, 404, { error: 'Review not found' });
      writeDb(db);
      return sendJson(res, 200, { ok: true, deletedId: id });
    }

    return sendJson(res, 400, { error: 'Unsupported action' });
  }

  return sendJson(res, 404, { error: 'Unknown API endpoint' });
}

const server = http.createServer(async (req, res) => {
  let urlObj;
  try {
    urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);
  } catch {
    return sendJson(res, 400, { error: 'Invalid request URL' });
  }

  if (urlObj.pathname === '/healthz') {
    const payload = JSON.stringify({ ok: true, status: 'healthy' });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(req.method === 'HEAD' ? undefined : payload);
  }
  if (urlObj.pathname.startsWith('/api/')) {
    return handleApi(req, res, urlObj);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Method Not Allowed');
  }

  const route = PUBLIC_FILES[urlObj.pathname];
  if (!route) {
    const notFound = fs.readFileSync(path.join(ROOT_DIR, '404.html'));
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : notFound);
  }

  const fullPath = path.join(ROOT_DIR, route.file);
  const content = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'Content-Type': route.mime,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  });
  res.end(req.method === 'HEAD' ? undefined : content);
});

server.listen(PORT, HOST, () => {
  console.log(`SOLVERA full-stack server running on http://localhost:${PORT}/ (bound ${HOST}:${PORT})`);
});

function shutdown(sig) {
  console.log(`Received ${sig}, shutting down cleanly...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
