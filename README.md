# SOLVERA — Official Website & Full-Stack Operations Platform

## Project Structure

- `index.html` — Official SOLVERA website (`Your Problem. Our Technology.`), including interactive Three.js 3D synthesis scenes, Solutions Workbench, 3-stage Problem-to-Solution Reactor, Approach conduit timeline, Industries blueprint inspector, Demonstration Concept Projects (`Our Work`), Editorial Philosophy & About, Genuine Client Reviews Carousel (strictly approved 4★–5★ display), FAQ, and 3-step / Quick Brief inquiry flows (`solvera994995@gmail.com`).
- `admin.html` — Authenticated Operations Console (`noindex,nofollow`) for moderating client reviews (`Approve`, `Reject`, `Delete Spam`) and tracking project inquiries.
- `server.js` — Zero-dependency Node.js server (`npm start`) for local & self-hosted full-stack operation on port `3456`, storing records server-side in `data/solvera.db.json` (excluded from public routes and Git).
- `netlify.toml` & `netlify/functions/` — Production serverless deployment functions (`reviews.js`, `admin-api.js`, `submit-inquiry.js`) for global CDN + HTTPS + continuous Git deployment.
- `privacy.html`, `terms.html`, `404.html`, `robots.txt`, `sitemap.xml` — Legal, error, and SEO files.
- `package.json` & `scripts/check-build.js` — Build/verification script (`npm run build`).

## Recommended Global Hosting Platform: Netlify

Netlify natively serves the static pages on global edge CDN with automatic HTTPS and routes `/api/*` directly to `netlify/functions/*` via `netlify.toml` with zero framework rewrite.

### Continuous Deployment Workflow (Ongoing Monthly Updates)

1. Edit HTML/CSS/JS locally in VS Code or any editor.
2. Run locally and test:
   ```bash
   npm run build
   npm start
   ```
3. Commit & push to GitHub:
   ```bash
   git add .
   git commit -m "Describe your update"
   git push origin main
   ```
4. Once GitHub is connected in Netlify, every push to `main` automatically runs `npm run build` and deploys live.
5. **Rollback anytime:** In Netlify Dashboard → **Deploys**, select any previous deployment and click **Publish deploy** to restore an earlier working version instantly.

## Required Production Environment Variables (Netlify Site Settings → Environment Variables)

Configure all variables listed in `.env.example` (never store real secrets in Git or frontend code):
- `SOLVERA_NOTIFY_EMAIL` — Target email (`solvera994995@gmail.com`)
- `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` — Persistent serverless storage for reviews and inquiries
- `ADMIN_PASSWORD_HASH` & `ADMIN_PASSWORD_SALT` & `SESSION_SECRET` — Secure server-side Admin Console login
- `RESEND_API_KEY` & `RESEND_FROM_EMAIL` — Automated confirmation & internal inquiry notifications
- `GEMINI_API_KEY` or `OPENAI_API_KEY` — Optional AI-structured inquiry brief extraction
- `GOOGLE_GBP_ACCESS_TOKEN`, `GOOGLE_GBP_ACCOUNT_ID`, `GOOGLE_GBP_LOCATION_ID` — Optional Official Google Business Profile Reviews API connection

## Connecting a Custom Domain (e.g. `solvera.com`)

1. Purchase your domain and add it under Netlify → **Domain management → Add a domain**.
2. Point DNS records (`A` / `CNAME`) per Netlify's instructions; HTTPS/SSL provisions automatically.
3. Update canonical domain URLs in `sitemap.xml` (replace `https://solvera.example/` with `https://yourdomain.com/`), add verified domain in Resend (`RESEND_FROM_EMAIL`), and push to `main`.

## Self-Hosted Ubuntu Deployment (VPS / Own Server)

See [DEPLOYMENT.md](./DEPLOYMENT.md) and the [deploy/](./deploy/) folder for self-hosting on Ubuntu 22.04/24.04 with Caddy automatic HTTPS, `systemd` or Docker Compose, repeatable Git deployments, and AES-256/GPG encrypted backups (`data/solvera.db.json`).
