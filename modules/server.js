'use strict';
// claim-pdf-server — HTML (one print part of a claim) -> vector PDF with real, selectable Arabic text, rendered by headless Chrome.
//   POST   /pdf                     body = html            -> application/pdf   (one part, one file)
//   POST   /job/:id/part/:n         body = html            -> {ok,pages}        (render part n and keep it on disk)
//   GET    /job/:id/merge?name=X                           -> application/pdf   (all parts of the job merged in order n)
//   DELETE /job/:id                                        -> {ok}
//   GET    /health                                         -> {ok}
// env: PORT (3001) · TOKEN (optional shared secret, sent by the page as x-token) · CONCURRENCY (3) · MARGIN_MM (8) · HOST (127.0.0.1; use 0.0.0.0 when deployed)
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright');
const { PDFDocument } = require('pdf-lib');

const PORT = +process.env.PORT || 3001, HOST = process.env.HOST || '127.0.0.1', TOKEN = process.env.TOKEN || '';
const CONCURRENCY = Math.max(1, +process.env.CONCURRENCY || 3), MARGIN = (+process.env.MARGIN_MM || 8) + 'mm';
const LOGO_URL = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
const JOBS_DIR = path.join(os.tmpdir(), 'claim-pdf-jobs'); fs.mkdirSync(JOBS_DIR, { recursive: true });

let browser = null, logoBuf = null;
async function getBrowser() {
  if (browser && browser.isConnected()) return browser;
  browser = await chromium.launch({ args: ['--disable-dev-shm-usage', '--font-render-hinting=none'] });
  return browser;
}
async function getLogo() {                       // fetched once, served to every page from memory (no network per document)
  if (logoBuf) return logoBuf;
  try { const r = await fetch(LOGO_URL); if (r.ok) logoBuf = Buffer.from(await r.arrayBuffer()); } catch (e) { console.warn('logo fetch failed', e.message); }
  return logoBuf;
}
// simple semaphore: at most CONCURRENCY Chrome pages render at once
let active = 0; const waiters = [];
const acquire = () => new Promise(res => { if (active < CONCURRENCY) { active++; res(); } else waiters.push(res); });
const release = () => { const w = waiters.shift(); if (w) w(); else active--; };

async function renderPdf(html) {
  await acquire();
  let ctx;
  try {
    const b = await getBrowser(), logo = await getLogo();
    ctx = await b.newContext();
    const page = await ctx.newPage();
    if (logo) await page.route(LOGO_URL, r => r.fulfill({ status: 200, contentType: 'image/png', body: logo }));
    await page.setContent(html, { waitUntil: 'load', timeout: 120000 });
    await page.evaluate(() => document.fonts && document.fonts.ready);
    return await page.pdf({ format: 'A4', preferCSSPageSize: true, printBackground: true, margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN } });   // @page cover (A4 landscape) is honoured
  } finally { if (ctx) await ctx.close().catch(() => {}); release(); }
}

const CORS = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-token', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600',
};
const send = (res, code, body, type) => { res.writeHead(code, { ...CORS, 'Content-Type': type || 'application/json' }); res.end(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body)); };
const readBody = req => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n > 400e6) { reject(new Error('body too large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c).toString('utf8'))); req.on('error', reject); });
const jobDir = id => { if (!/^[\w-]{4,64}$/.test(id)) throw new Error('bad job id'); return path.join(JOBS_DIR, id); };
const pageCount = async buf => (await PDFDocument.load(buf, { updateMetadata: false })).getPageCount();

async function handle(req, res) {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (p === '/health') return send(res, 200, { ok: true, active, queued: waiters.length });
  if (TOKEN && req.headers['x-token'] !== TOKEN) return send(res, 401, { error: 'bad token' });
  let m;
  if (req.method === 'POST' && p === '/pdf') { const pdf = await renderPdf(await readBody(req)); return send(res, 200, pdf, 'application/pdf'); }
  if (req.method === 'POST' && (m = p.match(/^\/job\/([^/]+)\/part\/(\d+)$/))) {
    const dir = jobDir(m[1]); fs.mkdirSync(dir, { recursive: true });
    const pdf = await renderPdf(await readBody(req));
    fs.writeFileSync(path.join(dir, String(m[2]).padStart(6, '0') + '.pdf'), pdf);
    return send(res, 200, { ok: true, part: +m[2], bytes: pdf.length, pages: await pageCount(pdf) });
  }
  if (req.method === 'GET' && (m = p.match(/^\/job\/([^/]+)\/merge$/))) {
    const dir = jobDir(m[1]); if (!fs.existsSync(dir)) return send(res, 404, { error: 'no such job' });
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.pdf')).sort();
    const out = await PDFDocument.create();
    for (const f of files) {
      const src = await PDFDocument.load(fs.readFileSync(path.join(dir, f)), { updateMetadata: false });
      (await out.copyPages(src, src.getPageIndices())).forEach(pg => out.addPage(pg));
    }
    return send(res, 200, Buffer.from(await out.save({ useObjectStreams: true })), 'application/pdf');
  }
  if (req.method === 'DELETE' && (m = p.match(/^\/job\/([^/]+)$/))) { fs.rmSync(jobDir(m[1]), { recursive: true, force: true }); return send(res, 200, { ok: true }); }
  return send(res, 404, { error: 'not found' });
}

http.createServer((req, res) => { handle(req, res).catch(e => { console.error(req.method, req.url, e); if (!res.headersSent) send(res, 500, { error: String(e.message || e) }); else res.end(); }); })
  .listen(PORT, HOST, () => console.log(`claim-pdf-server on http://${HOST}:${PORT}  (concurrency ${CONCURRENCY}${TOKEN ? ', token required' : ''})`));
setInterval(() => { const cut = Date.now() - 6 * 3600e3; try { for (const d of fs.readdirSync(JOBS_DIR)) { const p = path.join(JOBS_DIR, d); if (fs.statSync(p).mtimeMs < cut) fs.rmSync(p, { recursive: true, force: true }); } } catch {} }, 3600e3).unref();
process.on('SIGINT', async () => { try { await browser?.close(); } catch {} process.exit(0); });
