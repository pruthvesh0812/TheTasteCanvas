// Copies capture/index.html into the CAPTURE_HTML template literal in Code.gs, so the two never drift.
// Usage: node backend/scripts/sync-capture.js [--check]
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'capture/index.html'), 'utf8');
// Escape for a template literal so the page runs exactly as written.
const escaped = html.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const file = path.join(root, 'backend/apps-script/Code.gs');
const gs = fs.readFileSync(file, 'utf8');
const marker = 'const CAPTURE_HTML = `';
const at = gs.indexOf(marker);
if (at < 0) throw new Error('CAPTURE_HTML not found in Code.gs');
const next = gs.slice(0, at + marker.length) + escaped + '`;\n';
if (process.argv.includes('--check')) { if (next !== gs) { console.error('Code.gs is out of date. Run: node backend/scripts/sync-capture.js'); process.exit(1); } process.exit(0); }
fs.writeFileSync(file, next); console.log('Code.gs updated.');
