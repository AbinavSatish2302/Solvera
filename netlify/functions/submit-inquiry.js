const { isStoreConfigured, getList, saveList } = require('./lib/store');

const RATE_WINDOW_MS = 60 * 1000;
const recentIps = new Map();

function sanitize(str, max = 500) {
  return String(str || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}

async function analyzeWithAI(inquiry) {
  const prompt = [
    'You are SOLVERA\'s senior technical analyst. Analyze this client project inquiry honestly.',
    'STRICT RULE: Never invent facts, tools, numbers, or claims not provided by the client. Mark unknowns explicitly as unconfirmed.',
    'Return plain structured text with these exact headings:',
    '1. Business Overview',
    '2. Main Problem',
    '3. Current Workflow',
    '4. Identified Pain Points',
    '5. Desired Outcome',
    '6. Potential Technology Direction',
    '7. Important Requirements',
    '8. Missing Information',
    '9. Questions to Ask the Client',
    '10. Suggested Next Step',
    '',
    'CLIENT SUBMISSION:',
    JSON.stringify(inquiry, null, 2)
  ].join('\n');

  if (process.env.GEMINI_API_KEY) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
      }
    );
    if (!res.ok) throw new Error(`Gemini API HTTP ${res.status}`);
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  if (process.env.OPENAI_API_KEY) {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2
      })
    });
    if (!res.ok) throw new Error(`OpenAI API HTTP ${res.status}`);
    const data = await res.json();
    return data?.choices?.[0]?.message?.content || '';
  }

  return null;
}

async function sendEmail({ to, subject, text, replyTo }) {
  if (!process.env.RESEND_API_KEY) return false;
  const from = process.env.RESEND_FROM_EMAIL || 'SOLVERA <onboarding@resend.dev>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ from, to, subject, text, ...(replyTo ? { reply_to: replyTo } : {}) })
  });
  return res.ok;
}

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

  const inquiry = {
    id: `inq_${Date.now()}`,
    fullName: sanitize(body.fullName, 80),
    businessName: sanitize(body.businessName, 80),
    email: sanitize(body.email, 120),
    phone: sanitize(body.phone, 25),
    businessType: sanitize(body.businessType, 80),
    businessDescription: sanitize(body.businessDescription, 500),
    mainProblem: sanitize(body.mainProblem, 260),
    currentWorkflow: sanitize(body.currentWorkflow, 600),
    desiredOutcome: sanitize(body.desiredOutcome, 600),
    preferredSolution: sanitize(body.preferredSolution, 80),
    budgetRange: sanitize(body.budgetRange, 60),
    preferredTimeline: sanitize(body.preferredTimeline, 60),
    additionalInfo: sanitize(body.additionalInfo, 800),
    status: 'New',
    internalNotes: '',
    createdAt: new Date().toISOString()
  };

  if (!inquiry.fullName || !inquiry.businessName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email) || !inquiry.mainProblem) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Missing required valid fields (fullName, businessName, email, mainProblem).' }) };
  }

  let aiBrief = null;
  let aiStatus = 'not_configured';
  if (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY) {
    try {
      aiBrief = await analyzeWithAI(inquiry);
      aiStatus = aiBrief ? 'generated' : 'empty';
    } catch (err) {
      aiStatus = 'failed_preserved_raw';
    }
  }
  inquiry.aiBrief = aiBrief;
  inquiry.aiStatus = aiStatus;

  if (isStoreConfigured()) {
    try {
      const list = await getList('solvera:inquiries');
      list.unshift(inquiry);
      await saveList('solvera:inquiries', list.slice(0, 500));
    } catch (err) {
      return { statusCode: 500, body: JSON.stringify({ error: 'Failed to persist inquiry.' }) };
    }
  }

  const notifyTo = process.env.SOLVERA_NOTIFY_EMAIL || 'solvera994995@gmail.com';
  const internalText = [
    `NEW SOLVERA PROJECT INQUIRY — ${inquiry.businessName}`,
    '',
    'ORIGINAL SUBMISSION:',
    JSON.stringify(inquiry, null, 2),
    '',
    'AI PROJECT BRIEF:',
    aiBrief || `[AI brief not generated (${aiStatus}). Original inquiry preserved for manual review.]`
  ].join('\n');

  const clientText = [
    `Hi ${inquiry.fullName},`,
    '',
    `Thank you for sharing your project brief for ${inquiry.businessName} with SOLVERA.`,
    '',
    'We have received your problem summary and workflow details. Our team will review how your current operation runs and follow up with the next practical step.',
    '',
    `Summary recorded: ${inquiry.mainProblem}`,
    '',
    'Regards,',
    'SOLVERA — Your Problem. Our Technology.',
    notifyTo
  ].join('\n');

  const internalSent = await sendEmail({
    to: notifyTo,
    subject: `NEW SOLVERA PROJECT INQUIRY — ${inquiry.businessName}`,
    text: internalText,
    replyTo: inquiry.email
  });

  const clientSent = await sendEmail({
    to: inquiry.email,
    subject: "We've Received Your SOLVERA Project Inquiry",
    text: clientText,
    replyTo: notifyTo
  });

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ok: true,
      id: inquiry.id,
      aiStatus,
      emailDelivered: internalSent,
      clientConfirmed: clientSent
    })
  };
};
