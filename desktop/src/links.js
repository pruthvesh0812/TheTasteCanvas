/** Read a saved link's page: title, description, preview image and some text. */
const MAX_BYTES = 1_500_000;

function decode(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ').trim();
}

function meta(html, names) {
  for (const n of names) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*>`, 'i');
    const tag = html.match(re);
    if (tag) {
      const c = tag[0].match(/content=["']([^"']*)["']/i);
      if (c) return decode(c[1]);
    }
  }
  return '';
}

async function readPage(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only http and https links can be read');
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (TheTasteCanvas POC)', Accept: 'text/html,application/xhtml+xml' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('The page answered ' + res.status);
  const type = res.headers.get('content-type') || '';
  if (/application\/pdf/.test(type)) return { title: decodeURIComponent(url.split('/').pop() || 'PDF'), description: 'PDF document', image: '', text: '' };
  const reader = res.body.getReader();
  const chunks = []; let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); size += value.length;
  }
  reader.cancel().catch(() => {});
  const html = Buffer.concat(chunks).toString('utf8');
  const title = meta(html, ['og:title', 'twitter:title']) || decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  const description = meta(html, ['og:description', 'twitter:description', 'description']);
  let image = meta(html, ['og:image', 'og:image:url', 'twitter:image']);
  if (image) { try { image = new URL(image, res.url || url).href; } catch (e) { image = ''; } }
  const text = decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').slice(0, 20000);
  return { title, description, image, text };
}

async function downloadImage(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (TheTasteCanvas POC)' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('image ' + res.status);
  const mime = (res.headers.get('content-type') || 'image/jpeg').split(';')[0];
  if (!/^image\//.test(mime)) throw new Error('not an image');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > 8_000_000) throw new Error('image too large');
  return { buffer, mime };
}

module.exports = { readPage, downloadImage };
