// Unified persistence layer for SOLVERA:
// 1. PostgreSQL via process.env.DATABASE_URL (Render Free Postgres / Neon / Supabase / self-hosted PG)
// 2. Upstash Redis REST API via UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (optional serverless)
// 3. Local JSON file ./data/solvera.db.json (development fallback; ephemeral on Render Free without DB)

const fs = require('fs');
const path = require('path');
const { isStoreConfigured: isUpstashConfigured, getList, saveList } = require('../netlify/functions/lib/store');
const { sanitizeText } = require('../netlify/functions/lib/reviews-core');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const DB_FILE = path.join(DATA_DIR, 'solvera.db.json');

let pgPool = null;
let pgSchemaPromise = null;

function resolvePgSslOption(connectionString) {
  if (process.env.DATABASE_SSL === 'true') return { rejectUnauthorized: false };
  if (process.env.DATABASE_SSL === 'false') return false;
  try {
    const parsed = new URL(connectionString);
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (sslMode === 'disable') return false;
    if (['require', 'verify-ca', 'verify-full', 'no-verify'].includes(sslMode)) {
      return { rejectUnauthorized: false };
    }
    const host = (parsed.hostname || '').toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || !host.includes('.')) {
      return false;
    }
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

function createPgPool(sslOpt) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.PG_POOL_MAX || 5),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ...(sslOpt !== undefined ? { ssl: sslOpt } : {})
  });
  pool.on('error', err => {
    console.error('PostgreSQL pool background error:', err.message);
  });
  return pool;
}

const PG_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'website',
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending_approval',
  stars INTEGER NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  biz TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  quote TEXT NOT NULL,
  services JSONB NOT NULL DEFAULT '[]'::jsonb,
  category_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  profile_image TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  moderated_at TIMESTAMPTZ,
  submitter_ip_hint TEXT
);
CREATE INDEX IF NOT EXISTS idx_reviews_submitted_at ON reviews (submitted_at DESC);

CREATE TABLE IF NOT EXISTS inquiries (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  business_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  business_type TEXT NOT NULL DEFAULT '',
  business_description TEXT NOT NULL DEFAULT '',
  main_problem TEXT NOT NULL,
  current_workflow TEXT NOT NULL DEFAULT '',
  desired_outcome TEXT NOT NULL DEFAULT '',
  preferred_solution TEXT NOT NULL DEFAULT '',
  budget_range TEXT NOT NULL DEFAULT '',
  preferred_timeline TEXT NOT NULL DEFAULT '',
  additional_info TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'New',
  internal_notes TEXT NOT NULL DEFAULT '',
  ai_brief TEXT,
  ai_status TEXT NOT NULL DEFAULT 'not_configured',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inquiries_created_at ON inquiries (created_at DESC);
`;

async function ensurePgPool() {
  if (!pgSchemaPromise) {
    pgSchemaPromise = (async () => {
      let sslOpt = resolvePgSslOption(process.env.DATABASE_URL);
      pgPool = createPgPool(sslOpt);
      try {
        await pgPool.query(PG_SCHEMA_SQL);
      } catch (err) {
        const msg = String(err?.message || '');
        const sslUnsupported = /does not support SSL/i.test(msg);
        const sslRequired = /SSL.*required|no pg_hba\.conf entry.*no encryption|self-signed|TLS/i.test(msg);
        if (sslUnsupported && sslOpt !== false) {
          await pgPool.end().catch(() => {});
          pgPool = createPgPool(false);
          await pgPool.query(PG_SCHEMA_SQL);
        } else if (sslRequired && sslOpt === false) {
          await pgPool.end().catch(() => {});
          pgPool = createPgPool({ rejectUnauthorized: false });
          await pgPool.query(PG_SCHEMA_SQL);
        } else {
          throw err;
        }
      }
      return pgPool;
    })().catch(err => {
      pgSchemaPromise = null;
      if (pgPool) {
        pgPool.end().catch(() => {});
        pgPool = null;
      }
      throw err;
    });
  }
  return pgSchemaPromise;
}

function mapReviewRow(row) {
  return {
    id: row.id,
    source: row.source || 'website',
    externalId: row.external_id || null,
    status: row.status,
    stars: Number(row.stars),
    name: row.name,
    role: row.role || '',
    biz: row.biz || '',
    industry: row.industry || '',
    quote: row.quote,
    services: Array.isArray(row.services) ? row.services : [],
    categoryScores: row.category_scores && typeof row.category_scores === 'object' ? row.category_scores : {},
    profileImage: row.profile_image || null,
    submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : new Date().toISOString(),
    ...(row.moderated_at ? { moderatedAt: new Date(row.moderated_at).toISOString() } : {}),
    ...(row.submitter_ip_hint ? { submitterIpHint: row.submitter_ip_hint } : {})
  };
}

function mapInquiryRow(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    businessName: row.business_name,
    email: row.email,
    phone: row.phone || '',
    businessType: row.business_type || '',
    businessDescription: row.business_description || '',
    mainProblem: row.main_problem,
    currentWorkflow: row.current_workflow || '',
    desiredOutcome: row.desired_outcome || '',
    preferredSolution: row.preferred_solution || '',
    budgetRange: row.budget_range || '',
    preferredTimeline: row.preferred_timeline || '',
    additionalInfo: row.additional_info || '',
    status: row.status || 'New',
    internalNotes: row.internal_notes || '',
    aiBrief: row.ai_brief ?? null,
    aiStatus: row.ai_status || 'not_configured',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
}

// Local JSON file helpers
function ensureJsonFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ reviews: [], inquiries: [] }, null, 2));
  }
}

function readJsonDb() {
  ensureJsonFile();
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

function writeJsonDb(db) {
  ensureJsonFile();
  const tmp = `${DB_FILE}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function getStorageBackend() {
  if (process.env.DATABASE_URL) return 'postgres';
  if (isUpstashConfigured()) return 'upstash_redis';
  return 'json_file';
}

function getStorageInfo() {
  const backend = getStorageBackend();
  return {
    configured: true,
    backend,
    ephemeralWarning: Boolean(process.env.RENDER && backend === 'json_file')
  };
}

async function listReviews(limit = 500) {
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    const { rows } = await pool.query(
      'SELECT * FROM reviews ORDER BY submitted_at DESC LIMIT $1',
      [limit]
    );
    return rows.map(mapReviewRow);
  }
  if (backend === 'upstash_redis') {
    return (await getList('solvera:reviews')).slice(0, limit);
  }
  return readJsonDb().reviews.slice(0, limit);
}

async function createReview(record) {
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    await pool.query(
      `INSERT INTO reviews (
        id, source, external_id, status, stars, name, role, biz, industry,
        quote, services, category_scores, profile_image, submitted_at, submitter_ip_hint
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15)`,
      [
        record.id,
        record.source || 'website',
        record.externalId || null,
        record.status || 'pending_approval',
        record.stars,
        record.name,
        record.role || '',
        record.biz || '',
        record.industry || '',
        record.quote,
        JSON.stringify(record.services || []),
        JSON.stringify(record.categoryScores || {}),
        record.profileImage || null,
        record.submittedAt || new Date().toISOString(),
        record.submitterIpHint || null
      ]
    );
    return record;
  }
  if (backend === 'upstash_redis') {
    const list = await getList('solvera:reviews');
    list.unshift(record);
    await saveList('solvera:reviews', list.slice(0, 500));
    return record;
  }
  const db = readJsonDb();
  db.reviews.unshift(record);
  db.reviews = db.reviews.slice(0, 500);
  writeJsonDb(db);
  return record;
}

async function updateReviewStatus(id, status) {
  const moderatedAt = new Date().toISOString();
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    const { rows } = await pool.query(
      'UPDATE reviews SET status = $2, moderated_at = $3 WHERE id = $1 RETURNING *',
      [id, status, moderatedAt]
    );
    return rows[0] ? mapReviewRow(rows[0]) : null;
  }
  if (backend === 'upstash_redis') {
    const list = await getList('solvera:reviews');
    const item = list.find(r => r.id === id);
    if (!item) return null;
    item.status = status;
    item.moderatedAt = moderatedAt;
    await saveList('solvera:reviews', list);
    return item;
  }
  const db = readJsonDb();
  const item = db.reviews.find(r => r.id === id);
  if (!item) return null;
  item.status = status;
  item.moderatedAt = moderatedAt;
  writeJsonDb(db);
  return item;
}

async function deleteReview(id) {
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    const res = await pool.query('DELETE FROM reviews WHERE id = $1', [id]);
    return res.rowCount > 0;
  }
  if (backend === 'upstash_redis') {
    const list = await getList('solvera:reviews');
    const next = list.filter(r => r.id !== id);
    if (next.length === list.length) return false;
    await saveList('solvera:reviews', next);
    return true;
  }
  const db = readJsonDb();
  const prevLen = db.reviews.length;
  db.reviews = db.reviews.filter(r => r.id !== id);
  if (db.reviews.length === prevLen) return false;
  writeJsonDb(db);
  return true;
}

async function listInquiries(limit = 500) {
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    const { rows } = await pool.query(
      'SELECT * FROM inquiries ORDER BY created_at DESC LIMIT $1',
      [limit]
    );
    return rows.map(mapInquiryRow);
  }
  if (backend === 'upstash_redis') {
    return (await getList('solvera:inquiries')).slice(0, limit);
  }
  return readJsonDb().inquiries.slice(0, limit);
}

async function createInquiry(inquiry) {
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    await pool.query(
      `INSERT INTO inquiries (
        id, full_name, business_name, email, phone, business_type, business_description,
        main_problem, current_workflow, desired_outcome, preferred_solution, budget_range,
        preferred_timeline, additional_info, status, internal_notes, ai_brief, ai_status, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [
        inquiry.id,
        inquiry.fullName,
        inquiry.businessName,
        inquiry.email,
        inquiry.phone || '',
        inquiry.businessType || '',
        inquiry.businessDescription || '',
        inquiry.mainProblem,
        inquiry.currentWorkflow || '',
        inquiry.desiredOutcome || '',
        inquiry.preferredSolution || '',
        inquiry.budgetRange || '',
        inquiry.preferredTimeline || '',
        inquiry.additionalInfo || '',
        inquiry.status || 'New',
        inquiry.internalNotes || '',
        inquiry.aiBrief ?? null,
        inquiry.aiStatus || 'not_configured',
        inquiry.createdAt || new Date().toISOString()
      ]
    );
    return inquiry;
  }
  if (backend === 'upstash_redis') {
    const list = await getList('solvera:inquiries');
    list.unshift(inquiry);
    await saveList('solvera:inquiries', list.slice(0, 500));
    return inquiry;
  }
  const db = readJsonDb();
  db.inquiries.unshift(inquiry);
  db.inquiries = db.inquiries.slice(0, 500);
  writeJsonDb(db);
  return inquiry;
}

async function updateInquiry(id, { status, internalNotes }) {
  const cleanNotes = typeof internalNotes === 'string' ? sanitizeText(internalNotes, 1000) : undefined;
  const backend = getStorageBackend();
  if (backend === 'postgres') {
    const pool = await ensurePgPool();
    const { rows } = await pool.query(
      `UPDATE inquiries
       SET status = COALESCE($2, status),
           internal_notes = COALESCE($3, internal_notes)
       WHERE id = $1
       RETURNING *`,
      [id, status || null, cleanNotes !== undefined ? cleanNotes : null]
    );
    return rows[0] ? mapInquiryRow(rows[0]) : null;
  }
  if (backend === 'upstash_redis') {
    const list = await getList('solvera:inquiries');
    const item = list.find(i => i.id === id);
    if (!item) return null;
    if (status) item.status = status;
    if (cleanNotes !== undefined) item.internalNotes = cleanNotes;
    await saveList('solvera:inquiries', list);
    return item;
  }
  const db = readJsonDb();
  const item = db.inquiries.find(i => i.id === id);
  if (!item) return null;
  if (status) item.status = status;
  if (cleanNotes !== undefined) item.internalNotes = cleanNotes;
  writeJsonDb(db);
  return item;
}

async function getDashboardData() {
  const [inquiries, reviews] = await Promise.all([listInquiries(500), listReviews(500)]);
  const stats = {
    totalInquiries: inquiries.length,
    newInquiries: inquiries.filter(i => i.status === 'New').length,
    inProgressProjects: inquiries.filter(i => i.status === 'In Progress').length,
    completedProjects: inquiries.filter(i => i.status === 'Completed').length,
    totalReviews: reviews.length,
    pendingReviews: reviews.filter(r => r.status === 'pending_approval').length,
    approvedEligibleReviews: reviews.filter(r => r.status === 'approved' && (r.stars === 4 || r.stars === 5)).length
  };
  return { stats, inquiries, reviews };
}

async function close() {
  if (pgPool) {
    const p = pgPool;
    pgPool = null;
    pgSchemaPromise = null;
    await p.end().catch(() => {});
  }
}

module.exports = {
  getStorageBackend,
  getStorageInfo,
  listReviews,
  createReview,
  updateReviewStatus,
  deleteReview,
  listInquiries,
  createInquiry,
  updateInquiry,
  getDashboardData,
  close
};
