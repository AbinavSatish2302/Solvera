# Solvera
SOLVERA turns real business problems into practical technology solutions—from websites and apps to automation, AI, dashboards, and custom software. **Your Problem. Our Technology.**

## Project Structure

- `index.html` — Official SOLVERA website (`Your Problem. Our Technology.`), including interactive Three.js 3D synthesis scenes, Solutions Workbench, 3-stage Problem-to-Solution Reactor, Approach conduit timeline, Industries blueprint inspector, Demonstration Concept Projects (`Our Work`), Editorial Philosophy & About, Genuine Client Reviews Carousel (strictly approved 4★–5★ display), FAQ, and 3-step / Quick Brief inquiry flows (`solvera994995@gmail.com`).
- `admin.html` — Authenticated Operations Console (`noindex,nofollow`) for moderating client reviews (`Approve`, `Reject`, `Delete Spam`) and tracking project inquiries.
- `server.js` & `lib/db.js` — Production Node.js HTTP server (`npm start`) binding `process.env.PORT` (`0.0.0.0`), supporting PostgreSQL (`DATABASE_URL`), Upstash Redis REST API (`UPSTASH_REDIS_REST_*`), or local JSON fallback (`data/solvera.db.json`, excluded from Git).
- `render.yaml` — Render Free tier Blueprint deploying the Node.js Web Service (`solvera-web`) + Free PostgreSQL (`solvera-db`).
- `deploy/` & `DEPLOYMENT.md` — Optional self-hosted Ubuntu + Caddy / Docker Compose setup and encrypted backup scripts.
- `netlify.toml` & `netlify/functions/` — Optional Netlify serverless deployment adapters (`reviews.js`, `admin-api.js`, `submit-inquiry.js`).
- `privacy.html`, `terms.html`, `404.html`, `robots.txt`, `sitemap.xml` — Legal, error, and SEO files.
- `package.json` & `scripts/check-build.js` — Build/verification script (`npm run build`).

## Render Free Hosting & Continuous Updates

1. Edit HTML/CSS/JS locally in `/Users/.../vynex` and test:
   ```bash
   npm run build
   npm start
   ```
2. Commit and push to `origin/main`:
   ```bash
   git add .
   git commit -m "Describe your update"
   git push origin main
   ```
3. On Render (`solvera-web`), auto-deploy or **Manual Deploy → Deploy latest commit** builds with `npm install && npm run build` and starts `npm start`.

> **Render Free Tier Database Limitation:** Render Free PostgreSQL expires 30 days after creation (followed by a 14-day grace period before deletion) with a 1 GB storage cap and no automated backups. Replace `DATABASE_URL` with a long-lived PostgreSQL connection string (e.g., Neon, Supabase, or paid Render Postgres) before expiry if permanent retention is required.

## Environment Variables (Configure in Host Settings — Never Commit Secrets)

See [`.env.example`](./.env.example):
- `DATABASE_URL` — PostgreSQL connection string (auto-injected by Render via `render.yaml`)
- `ADMIN_PASSWORD_HASH` & `ADMIN_PASSWORD_SALT` & `SESSION_SECRET` — Required for `/admin.html` login
- `SOLVERA_NOTIFY_EMAIL` — Target email (`solvera994995@gmail.com`)
- `RESEND_API_KEY` & `RESEND_FROM_EMAIL` — Optional automated email delivery
- `GEMINI_API_KEY` or `OPENAI_API_KEY` — Optional AI project brief analysis
- `GOOGLE_GBP_ACCESS_TOKEN`, `GOOGLE_GBP_ACCOUNT_ID`, `GOOGLE_GBP_LOCATION_ID` — Optional Google Business Profile Reviews sync
