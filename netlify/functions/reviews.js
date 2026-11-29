const { isStoreConfigured, getList, saveList } = require('./lib/store');
const {
  parseReviewSubmission,
  buildPublicReviewFeed,
  fetchGoogleBusinessReviews
} = require('./lib/reviews-core');

const recentReviewIps = new Map();

exports.handler = async event => {
  if (event.httpMethod === 'GET') {
    const extResult = await fetchGoogleBusinessReviews();
    let websiteReviews = [];
    if (isStoreConfigured()) {
      try {
        websiteReviews = await getList('solvera:reviews');
      } catch {
        return { statusCode: 500, body: JSON.stringify({ error: 'Unable to fetch reviews.' }) };
      }
    }
    const eligible = buildPublicReviewFeed(websiteReviews, extResult.reviews);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({
        reviews: eligible,
        sources: {
          websiteStorageConfigured: isStoreConfigured(),
          googleBusinessConfigured: extResult.configured
        }
      })
    };
  }

  if (event.httpMethod === 'POST') {
    const ip = event.headers['x-forwarded-for'] || 'unknown';
    const now = Date.now();
    const prev = recentReviewIps.get(ip) || 0;
    if (now - prev < 10000) {
      return { statusCode: 429, body: JSON.stringify({ error: 'Please wait a few seconds before submitting another review.' }) };
    }

    let body;
    try {
      body = JSON.parse(event.body || '{}');
    } catch {
      return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON payload' }) };
    }

    const parsed = parseReviewSubmission(body, ip);
    if (parsed.error) {
      return { statusCode: 400, body: JSON.stringify({ error: parsed.error }) };
    }

    if (!isStoreConfigured()) {
      return {
        statusCode: 503,
        body: JSON.stringify({
          error: 'Backend review storage is not configured yet (set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN).'
        })
      };
    }

    try {
      const list = await getList('solvera:reviews');
      list.unshift(parsed.record);
      await saveList('solvera:reviews', list.slice(0, 500));
      recentReviewIps.set(ip, now);
      return {
        statusCode: 201,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ok: true, id: parsed.record.id, status: parsed.record.status })
      };
    } catch {
      return { statusCode: 500, body: JSON.stringify({ error: 'Failed to store review.' }) };
    }
  }

  return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
};
