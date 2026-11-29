const { isStoreConfigured, getList, saveList } = require('./lib/store');
const { buildInquiryRecord, enrichAndNotifyInquiry } = require('./lib/inquiry-core');

const RATE_WINDOW_MS = 60 * 1000;
const recentIps = new Map();

exports.handler = async event => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  const ip = event.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  const prev = recentIps.get(ip) || 0;
  if (now - prev < 5000) {
    return { statusCode: 429, body: JSON.stringify({ error: 'Please wait a moment before submitting again.' }) };
  }
  recentIps.set(ip, now);
  if (recentIps.size > 500) {
    for (const [k, t] of recentIps) if (now - t > RATE_WINDOW_MS) recentIps.delete(k);
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON payload' }) };
  }

  if (body._hp) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Spam check triggered' }) };
  }

  const inquiry = buildInquiryRecord(body);

  if (!inquiry.fullName || !inquiry.businessName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email) || !inquiry.mainProblem) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Missing required valid fields (fullName, businessName, email, mainProblem).' }) };
  }

  const { aiStatus, emailDelivered, clientConfirmed } = await enrichAndNotifyInquiry(inquiry);

  if (isStoreConfigured()) {
    try {
      const list = await getList('solvera:inquiries');
      list.unshift(inquiry);
      await saveList('solvera:inquiries', list.slice(0, 500));
    } catch (err) {
      return { statusCode: 500, body: JSON.stringify({ error: 'Failed to persist inquiry.' }) };
    }
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ok: true,
      id: inquiry.id,
      aiStatus,
      emailDelivered,
      clientConfirmed
    })
  };
};
