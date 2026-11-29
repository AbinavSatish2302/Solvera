// Shared review validation, spam filtering, 4-5 star eligibility filter,
// and official Google Business Profile API connector (no scraping, no fake data).

function sanitizeText(str, max = 500) {
  return String(str || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}

function validateProfileImage(dataUrl) {
  if (!dataUrl) return null;
  const raw = String(dataUrl).trim();
  if (raw.length > 52000) {
    return { error: 'Profile image exceeds 50KB compressed limit.' };
  }
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw)) {
    return { error: 'Invalid profile image format. Only PNG, JPEG, or WebP data URLs are allowed.' };
  }
  return { value: raw };
}

function detectSpam({ _hp, elapsedMs, name, quote }) {
  if (_hp) return 'Honeypot field filled';
  if (typeof elapsedMs === 'number' && elapsedMs >= 0 && elapsedMs < 800) return 'Submitted too quickly';
  const urlMatches = quote.match(/https?:\/\/|www\./gi) || [];
  if (urlMatches.length > 0) return 'External links not permitted in review text';
  if (/(.)\1{9,}/.test(quote) || /(.)\1{7,}/.test(name)) return 'Repetitive character spam pattern';
  return null;
}

function parseReviewSubmission(body, ip = 'unknown') {
  const stars = Number(body.stars);
  const name = sanitizeText(body.name, 60);
  const role = sanitizeText(body.role, 60);
  const biz = sanitizeText(body.biz, 80);
  const industry = sanitizeText(body.industry, 40);
  const quote = sanitizeText(body.quote, 600);
  const services = Array.isArray(body.services)
    ? body.services.map(s => sanitizeText(s, 30)).filter(Boolean).slice(0, 8)
    : [];

  if (!name || name.length < 2) return { error: 'Client name is required (at least 2 characters).' };
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { error: 'Valid star rating between 1 and 5 is required.' };
  if (!quote || quote.length < 8) return { error: 'Written review is required (at least 8 characters).' };

  const imgCheck = validateProfileImage(body.profileImage);
  if (imgCheck?.error) return { error: imgCheck.error };

  const spamReason = detectSpam({
    _hp: body._hp,
    elapsedMs: body.elapsedMs,
    name,
    quote
  });
  if (spamReason) return { error: `Submission flagged by spam protection: ${spamReason}`, isSpam: true };

  const allowedCats = ['Communication', 'Understanding of requirements', 'Solution quality', 'Delivery', 'Support'];
  const categoryScores = {};
  if (body.categoryScores && typeof body.categoryScores === 'object') {
    allowedCats.forEach(cat => {
      const val = Number(body.categoryScores[cat]);
      if (Number.isInteger(val) && val >= 1 && val <= 5) categoryScores[cat] = val;
    });
  }

  return {
    record: {
      id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      source: 'website',
      externalId: null,
      status: 'pending_approval',
      stars, // Original rating preserved verbatim; never modified
      name,
      role,
      biz,
      industry,
      quote,
      services,
      categoryScores,
      profileImage: imgCheck ? imgCheck.value : null,
      submittedAt: new Date().toISOString(),
      submitterIpHint: String(ip).slice(0, 45)
    }
  };
}

// Strict Section 3 filtering: only approved + integer stars 4 or 5; never mutates stored stars.
function toPublicEligibleReview(r) {
  if (!r || r.status !== 'approved') return null;
  const rating = Number(r.stars);
  if (!Number.isInteger(rating) || rating < 4 || rating > 5) return null;
  return {
    id: r.id,
    source: r.source === 'google_business_profile' ? 'google_business_profile' : 'website',
    externalId: r.externalId || null,
    status: 'approved',
    stars: rating,
    ratingText: `${rating}.0/5`,
    name: r.name,
    role: r.role || '',
    biz: r.biz || '',
    industry: r.industry || '',
    quote: r.quote,
    services: Array.isArray(r.services) ? r.services : [],
    profileImage: r.profileImage || null,
    submittedAt: r.submittedAt
  };
}

function buildPublicReviewFeed(websiteReviews = [], externalReviews = []) {
  const seenExternal = new Set();
  const out = [];

  for (const r of websiteReviews) {
    const clean = toPublicEligibleReview({ ...r, source: 'website' });
    if (clean) out.push(clean);
  }

  for (const ext of externalReviews) {
    const extKey = `${ext.source}:${ext.externalId || ext.id}`;
    if (seenExternal.has(extKey)) continue;
    seenExternal.add(extKey);
    const clean = toPublicEligibleReview(ext);
    if (clean) out.push(clean);
  }

  return out;
}

function isGoogleBusinessConfigured() {
  return Boolean(
    process.env.GOOGLE_GBP_ACCESS_TOKEN &&
    process.env.GOOGLE_GBP_ACCOUNT_ID &&
    process.env.GOOGLE_GBP_LOCATION_ID
  );
}

async function fetchGoogleBusinessReviews() {
  if (!isGoogleBusinessConfigured()) {
    return { configured: false, reviews: [] };
  }
  const starMap = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
  const acc = encodeURIComponent(process.env.GOOGLE_GBP_ACCOUNT_ID);
  const loc = encodeURIComponent(process.env.GOOGLE_GBP_LOCATION_ID);
  const url = `https://mybusiness.googleapis.com/v4/accounts/${acc}/locations/${loc}/reviews?pageSize=50`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${process.env.GOOGLE_GBP_ACCESS_TOKEN}` }
    });
    if (!res.ok) return { configured: true, error: `HTTP ${res.status}`, reviews: [] };
    const data = await res.json();
    const mapped = (data.reviews || []).map(item => ({
      id: `gbp_${item.reviewId}`,
      source: 'google_business_profile',
      externalId: item.reviewId,
      status: 'approved',
      stars: starMap[item.starRating] || 0,
      name: item.reviewer?.displayName || 'Google Reviewer',
      role: 'Verified Google Review',
      biz: '',
      quote: sanitizeText(item.comment || '', 600),
      services: [],
      profileImage: null,
      submittedAt: item.createTime || item.updateTime || new Date().toISOString()
    })).filter(r => r.quote && r.stars >= 1);
    return { configured: true, reviews: mapped };
  } catch (err) {
    return { configured: true, error: 'Unable to reach Google Business Profile API', reviews: [] };
  }
}

module.exports = {
  sanitizeText,
  parseReviewSubmission,
  buildPublicReviewFeed,
  isGoogleBusinessConfigured,
  fetchGoogleBusinessReviews
};
