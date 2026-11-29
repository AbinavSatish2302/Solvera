const {
  COOKIE_NAME,
  parseCookies,
  signSession,
  verifySession,
  verifyPassword,
  makeCookieHeader,
  clearCookieHeader
} = require('./lib/auth');
const { isStoreConfigured, getList, saveList } = require('./lib/store');
const { isGoogleBusinessConfigured, sanitizeText } = require('./lib/reviews-core');

const VALID_INQUIRY_STATUSES = ['New', 'Reviewing', 'Discovery', 'Proposal', 'In Progress', 'Completed'];
const VALID_REVIEW_STATUSES = ['pending_approval', 'approved', 'rejected', 'archived'];

exports.handler = async event => {
  const action = event.queryStringParameters?.action || '';
  const sessionSecret = process.env.SESSION_SECRET;
  const authConfigured = Boolean(process.env.ADMIN_PASSWORD_HASH && sessionSecret);
  const isHttps = event.headers['x-forwarded-proto'] === 'https';

  if (action === 'health') {
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        authConfigured,
        storeConfigured: isStoreConfigured(),
        googleBusinessConfigured: isGoogleBusinessConfigured(),
        aiConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY),
        emailConfigured: Boolean(process.env.RESEND_API_KEY)
      })
    };
  }

  if (!authConfigured) {
    return {
      statusCode: 503,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error: 'Server admin credentials are not configured (set ADMIN_PASSWORD_HASH and SESSION_SECRET environment variables).'
      })
    };
  }

  let body = {};
  if (event.body) {
    try { body = JSON.parse(event.body); } catch { return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON' }) }; }
  }

  if (event.httpMethod === 'POST' && action === 'login') {
    if (!verifyPassword(body.password)) {
      return { statusCode: 401, body: JSON.stringify({ error: 'Invalid credentials.' }) };
    }
    const token = signSession({ role: 'admin', exp: Date.now() + 12 * 3600 * 1000 }, sessionSecret);
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Set-Cookie': makeCookieHeader(token, 43200, isHttps)
      },
      body: JSON.stringify({ ok: true })
    };
  }

  if (event.httpMethod === 'POST' && action === 'logout') {
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Set-Cookie': clearCookieHeader(isHttps)
      },
      body: JSON.stringify({ ok: true })
    };
  }

  const cookies = parseCookies(event.headers.cookie || '');
  const session = verifySession(cookies[COOKIE_NAME], sessionSecret);
  if (!session || session.role !== 'admin') {
    return { statusCode: 401, body: JSON.stringify({ error: 'Authentication required.' }) };
  }

  if (!isStoreConfigured()) {
    return {
      statusCode: 503,
      body: JSON.stringify({ error: 'Database storage not configured (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).' })
    };
  }

  if (event.httpMethod === 'GET' && action === 'dashboard') {
    const [inquiries, reviews] = await Promise.all([
      getList('solvera:inquiries'),
      getList('solvera:reviews')
    ]);
    const stats = {
      totalInquiries: inquiries.length,
      newInquiries: inquiries.filter(i => i.status === 'New').length,
      inProgressProjects: inquiries.filter(i => i.status === 'In Progress').length,
      completedProjects: inquiries.filter(i => i.status === 'Completed').length,
      totalReviews: reviews.length,
      pendingReviews: reviews.filter(r => r.status === 'pending_approval').length,
      approvedEligibleReviews: reviews.filter(r => r.status === 'approved' && (r.stars === 4 || r.stars === 5)).length
    };
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ stats, inquiries, reviews })
    };
  }

  if (event.httpMethod === 'PATCH' && action === 'inquiry') {
    const { id, status, internalNotes } = body;
    if (!id) return { statusCode: 400, body: JSON.stringify({ error: 'Inquiry id required' }) };
    if (status && !VALID_INQUIRY_STATUSES.includes(status)) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Invalid inquiry status' }) };
    }
    const list = await getList('solvera:inquiries');
    const item = list.find(i => i.id === id);
    if (!item) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
    if (status) item.status = status;
    if (typeof internalNotes === 'string') item.internalNotes = sanitizeText(internalNotes, 1000);
    await saveList('solvera:inquiries', list);
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, item }) };
  }

  if (event.httpMethod === 'PATCH' && action === 'review') {
    const { id, status } = body;
    if (!id || !VALID_REVIEW_STATUSES.includes(status)) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Valid review id and status required' }) };
    }
    const list = await getList('solvera:reviews');
    const item = list.find(r => r.id === id);
    if (!item) return { statusCode: 404, body: JSON.stringify({ error: 'Review not found' }) };
    item.status = status;
    item.moderatedAt = new Date().toISOString();
    await saveList('solvera:reviews', list);
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, item }) };
  }

  if ((event.httpMethod === 'DELETE' || event.httpMethod === 'POST') && action === 'delete_review') {
    const id = body.id || event.queryStringParameters?.id;
    if (!id) return { statusCode: 400, body: JSON.stringify({ error: 'Review id required' }) };
    const list = await getList('solvera:reviews');
    const filtered = list.filter(r => r.id !== id);
    if (filtered.length === list.length) {
      return { statusCode: 404, body: JSON.stringify({ error: 'Review not found' }) };
    }
    await saveList('solvera:reviews', filtered);
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, deletedId: id }) };
  }

  return { statusCode: 400, body: JSON.stringify({ error: 'Unsupported action' }) };
};
