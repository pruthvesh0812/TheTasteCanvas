/**
 * Where the library link and passcode come from. Never committed: config.json is git-ignored.
 * Order: environment variables win, then the JSON file (TASTE_CANVAS_CONFIG, else mcp/config.json).
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function loadConfig(env = process.env) {
  const file = env.TASTE_CANVAS_CONFIG ? path.resolve(env.TASTE_CANVAS_CONFIG) : path.join(ROOT, 'config.json');
  let fromFile = {};
  if (fs.existsSync(file)) {
    try { fromFile = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error(`Could not read ${file}: it is not valid JSON.`); }
  }
  const endpoint = String(env.TASTE_CANVAS_URL || fromFile.endpoint || '').trim();
  const passcode = String(env.TASTE_CANVAS_PASSCODE || fromFile.passcode || '');
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(endpoint)) {
    throw new Error(`Set "endpoint" (your Apps Script /exec URL) in ${file}, or TASTE_CANVAS_URL. Copy config.example.json to config.json.`);
  }
  if (!passcode) throw new Error(`Set "passcode" in ${file}, or TASTE_CANVAS_PASSCODE.`);
  // Optional, only for ask_canvas. Same names as desktop/.env; the file's "ai" block or the environment.
  const a = fromFile.ai || {};
  const ai = {
    provider: env.AI_PROVIDER || a.provider || '',
    openrouterKey: env.OPENROUTER_API_KEY || a.openrouterKey || '', openrouterModel: env.OPENROUTER_MODEL || a.openrouterModel || '',
    geminiKey: env.GEMINI_API_KEY || a.geminiKey || '', geminiModel: env.GEMINI_MODEL || a.geminiModel || '',
  };
  return { endpoint, passcode, ai, cacheDir: path.resolve(env.TASTE_CANVAS_CACHE || path.join(ROOT, '.cache')), file };
}

module.exports = { loadConfig };
