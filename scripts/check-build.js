const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const requiredFiles = [
  'index.html',
  'privacy.html',
  'terms.html',
  '404.html',
  'admin.html',
  'robots.txt',
  'sitemap.xml',
  'server.js',
  'render.yaml',
  'lib/db.js',
  'DEPLOYMENT.md',
  'netlify.toml',
  'netlify/functions/reviews.js',
  'netlify/functions/admin-api.js',
  'netlify/functions/submit-inquiry.js',
  'netlify/functions/lib/auth.js',
  'netlify/functions/lib/store.js',
  'netlify/functions/lib/reviews-core.js',
  'netlify/functions/lib/inquiry-core.js',
  'deploy/Dockerfile',
  'deploy/docker-compose.yml',
  'deploy/Caddyfile',
  'deploy/solvera.service',
  'deploy/ubuntu-setup.sh',
  'deploy/deploy.sh',
  'deploy/backup.sh',
  'deploy/.env.example'
];

for (const rel of requiredFiles) {
  if (!fs.existsSync(path.join(root, rel))) {
    console.error(`Missing required production file: ${rel}`);
    process.exit(1);
  }
}

for (const htmlFile of ['index.html', 'admin.html', 'privacy.html', 'terms.html', '404.html']) {
  const html = fs.readFileSync(path.join(root, htmlFile), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  scripts.forEach(m => {
    const tag = m[0].slice(0, m[0].indexOf('>'));
    if (tag.includes('application/ld+json')) JSON.parse(m[1]);
    else new Function(m[1]);
  });
  const dead = (html.match(/href=["']#["']/g) || []).length;
  if (dead > 0) {
    console.error(`${htmlFile} contains ${dead} dead href="#" placeholder links`);
    process.exit(1);
  }
}

console.log('SOLVERA production verification build passed:', requiredFiles.length, 'files checked.');
