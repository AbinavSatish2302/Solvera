// SOLVERA Full-Stack Node Server (Render Free Web Service, Local Dev & Self-Hosted)
// Serves public static allowlist + real persisted API endpoints (/api/reviews, /api/admin-api, /api/submit-inquiry).
// Uses PostgreSQL when DATABASE_URL is configured (recommended for Render), Upstash Redis if configured,
// or server-only ./data/solvera.db.json locally (never publicly accessible).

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
  parseReviewSubmission,
  buildPublicReviewFeed,
  isGoogleBusinessConfigured,
  fetchGoogleBusinessReviews
} = require('./netlify/functions/lib/reviews-core');
const {
  buildInquiryRecord,
  enrichAndNotifyInquiry
} = require('./netlify/functions/lib/inquiry-core');
const db = require('./lib/db');

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;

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
      const [websiteReviews, extResult] = await Promise.all([
        db.listReviews(500),
        fetchGoogleBusinessReviews()
      ]);
      const eligible = buildPublicReviewFeed(websiteReviews, extResult.reviews);
      return sendJson(res, 200, {
        reviews: eligible,
        sources: {
          websiteStorageConfigured: true,
          storageBackend: db.getStorageBackend(),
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

      await db.createReview(parsed.record);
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

    await db.createInquiry(inquiry);
    inquiryRateMap.set(ip, now);
    pruneTimestampMap(inquiryRateMap, 60 * 1000);

    return sendJson(res, 200, {
      ok: true,
      id: inquiry.id,
      savedToDb: true,
      storageBackend: db.getStorageBackend(),
      emailDelivered,
      clientConfirmed,
      aiStatus
    });
  }

  if (pathname === '/api/admin-api') {
    const action = urlObj.searchParams.get('action') || '';
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);

    if (action === 'health') {
      const storage = db.getStorageInfo();
      return sendJson(res, 200, {
        authConfigured,
        storeConfigured: storage.configured,
        storageBackend: storage.backend,
        ephemeralStorageWarning: storage.ephemeralWarning,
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

    if (req.method === 'GET' && action === 'dashboard') {
      const data = await db.getDashboardData();
      return sendJson(res, 200, data);
    }

    if (req.method === 'PATCH' && action === 'inquiry') {
      const { id, status, internalNotes } = body;
      if (!id) return sendJson(res, 400, { error: 'Inquiry id required' });
      if (status && !VALID_INQUIRY_STATUSES.includes(status)) return sendJson(res, 400, { error: 'Invalid status' });
      const item = await db.updateInquiry(id, { status, internalNotes });
      if (!item) return sendJson(res, 404, { error: 'Not found' });
      return sendJson(res, 200, { ok: true, item });
    }

    if (req.method === 'PATCH' && action === 'review') {
      const { id, status } = body;
      if (!id || !VALID_REVIEW_STATUSES.includes(status)) {
        return sendJson(res, 400, { error: 'Valid review id and status required' });
      }
      const item = await db.updateReviewStatus(id, status);
      if (!item) return sendJson(res, 404, { error: 'Review not found' });
      return sendJson(res, 200, { ok: true, item });
    }

    if ((req.method === 'DELETE' || req.method === 'POST') && action === 'delete_review') {
      const id = body.id || urlObj.searchParams.get('id');
      if (!id) return sendJson(res, 400, { error: 'Review id required' });
      const deleted = await db.deleteReview(id);
      if (!deleted) return sendJson(res, 404, { error: 'Review not found' });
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
    const payload = JSON.stringify({ ok: true, status: 'healthy', storage: db.getStorageBackend() });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(req.method === 'HEAD' ? undefined : payload);
  }
  if (urlObj.pathname.startsWith('/api/')) {
    try {
      return await handleApi(req, res, urlObj);
    } catch (err) {
      console.error('API error:', err.message);
      if (!res.headersSent) {
        return sendJson(res, 500, { error: 'Internal server error' });
      }
      return;
    }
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
  server.close(async () => {
    await db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
