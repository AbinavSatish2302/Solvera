// Lightweight Upstash Redis REST adapter for serverless persistence.
// Requires UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN env vars.

function isStoreConfigured() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

async function redisCmd(args) {
  if (!isStoreConfigured()) {
    throw new Error('Persistent storage not configured (missing UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN)');
  }
  const res = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(args)
  });
  if (!res.ok) throw new Error(`Storage error (${res.status})`);
  const data = await res.json();
  return data.result;
}

async function getList(key) {
  const raw = await redisCmd(['GET', key]);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

async function saveList(key, items) {
  await redisCmd(['SET', key, JSON.stringify(items)]);
}

module.exports = { isStoreConfigured, getList, saveList };
