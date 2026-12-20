// Builds the GitHub Pages site into ./_site:  /  = the canvas app (same renderer as the desktop app),  /capture/  = the phone page.
// Usage: node web/build.js
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..'), out = path.join(root, '_site');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const copy = (from, to) => fs.cpSync(path.join(root, from), path.join(out, to), { recursive: true });
['app.js', 'match.js', 'styles.css'].forEach(f => copy('desktop/renderer/' + f, f));
copy('desktop/src/ai.js', 'ai.js'); copy('web/dc-web.js', 'dc-web.js'); copy('web/site-config.js', 'site-config.js'); copy('capture', 'capture'); copy('web/setup', 'setup'); copy('backend/apps-script/Code.gs', 'setup/Code.gs');
let html = fs.readFileSync(path.join(root, 'desktop/renderer/index.html'), 'utf8');
const csp = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; script-src 'self' https://accounts.google.com/gsi/client; " +
  "frame-src https://accounts.google.com; connect-src 'self' https://script.google.com https://script.googleusercontent.com https://openrouter.ai https://generativelanguage.googleapis.com https://accounts.google.com";
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
if (!html.includes('<script src="match.js">')) throw new Error('index.html changed: expected the match.js script tag');
html = html.replace('<script src="match.js"></script>', '<script src="ai.js"></script>\n<script src="site-config.js"></script>\n<script src="dc-web.js"></script>\n<script src="match.js"></script>');
html = html.replace('</head>', '<link rel="icon" href="capture/icon.svg" type="image/svg+xml">\n</head>');
fs.writeFileSync(path.join(out, 'index.html'), html);
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('Built', out);
