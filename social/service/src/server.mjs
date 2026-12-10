// Admin page + JSON API for the social posting service, and the timers that publish and draft.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cfg, loadSettings, PLATFORMS } from './config.mjs';
import * as db from './db.mjs';
import { importQueue, validate, scheduledAt, STATUSES, CARD_STYLES } from './posts.mjs';
import { tick, platformStatus, publishers, todayInZone } from './worker.mjs';
import { draftWeek, rewrite, maybeDraft } from './drafter.mjs';

let drafting = null; // { monday, started } while Claude is writing a week
import { renderCard } from './cards.mjs';
import { addDays, mondayOf } from './time.mjs';
import * as linkedin from './publishers/linkedin.mjs';
import * as x from './publishers/x.mjs';
import * as agent from './agent.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, '..', 'public');

// ── sessions ───────────────────────────────────────────────────────────────
const sign = (v) => crypto.createHmac('sha256', cfg.sessionSecret).update(v).digest('base64url');
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function authed(req) {
  const c = cookies(req).sa;
  if (!c || !cfg.adminPassword) return false;
  const [exp, mac] = c.split('.');
  return mac && safeEq(mac, sign(`s.${exp}`)) && Number(exp) > Date.now();
}
const secureCookie = (req) => cfg.publicUrl.startsWith('https://') && !/^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');
const setCookie = (req, res, name, value, maxAge) =>
  res.setHeader('Set-Cookie', `${name}=${value}; Path=/social; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookie(req) ? '; Secure' : ''}`);

const attempts = new Map(); // ip → [timestamps] for the login rate limit
function tooMany(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60000);
  attempts.set(ip, list);
  return list.length >= 10;
}

// ── helpers ────────────────────────────────────────────────────────────────
const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};
const readBody = (req) => new Promise((resolve, reject) => {
  let s = '';
  req.on('data', (c) => { s += c; if (s.length > 200000) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error('bad json')); } });
});
const ipOf = (req) => req.headers['x-real-ip'] || req.socket.remoteAddress;

// Test-mode (dry run) posts were never really sent, so they can still be edited and sent again.
const sent = (p) => ['published', 'publishing'].includes(p.status) && p.remote_url !== 'dry-run';

async function postOr404(res, id) {
  const p = await db.getPost(id);
  if (!p) send(res, 404, { error: 'not found' });
  return p;
}

// ── routes ─────────────────────────────────────────────────────────────────
async function api(req, res, url) {
  const m = req.method;
  const route = url.pathname.replace(/^\/social\/api/, '');

  if (route === '/login' && m === 'POST') {
    if (!cfg.adminPassword) return send(res, 503, { error: 'Set SOCIAL_ADMIN_PASSWORD in .env to use this page.' });
    const ip = ipOf(req);
    if (tooMany(ip)) return send(res, 429, { error: 'Too many attempts. Wait 15 minutes.' });
    const { password = '' } = await readBody(req);
    if (!safeEq(sign(`p.${password}`), sign(`p.${cfg.adminPassword}`))) {
      attempts.get(ip).push(Date.now());
      return send(res, 401, { error: 'Wrong password' });
    }
    const exp = Date.now() + 14 * 864e5;
    setCookie(req, res, 'sa', `${exp}.${sign(`s.${exp}`)}`, 14 * 86400);
    return send(res, 200, { ok: true });
  }
  if (!authed(req)) return send(res, 401, { error: 'signed out', configured: !!cfg.adminPassword });
  // Every change must come from our own page's script (blocks cross-site form posts).
  if (m !== 'GET' && req.headers['x-requested-with'] !== 'adastra') return send(res, 403, { error: 'missing header' });

  if (route === '/logout' && m === 'POST') { setCookie(req, res, 'sa', '', 0); return send(res, 200, { ok: true }); }

  if (route === '/state' && m === 'GET') {
    const settings = loadSettings();
    return send(res, 200, {
      dryRun: cfg.dryRun, aiEnabled: !!cfg.anthropicKey, drafting, autoApprove: !!settings.autoApprove, today: todayInZone(), timezone: settings.timezone,
      perDay: Object.fromEntries(Object.entries(settings.platforms).map(([k, v]) => [k, v.perDay])),
      draftingDay: settings.drafting, platforms: await platformStatus(), publicUrl: cfg.publicUrl,
      linkedinRedirect: linkedin.redirectUri(), xRedirect: x.redirectUri(),
    });
  }

  if (route === '/posts' && m === 'GET') {
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) return send(res, 400, { error: 'from/to required' });
    return send(res, 200, { posts: await db.listPosts({ from, to }) });
  }

  let mm;
  if ((mm = route.match(/^\/posts\/([\w-]+)$/)) && m === 'POST') {
    const p = await postOr404(res, mm[1]);
    if (!p) return;
    const b = await readBody(req);
    if (sent(p)) return send(res, 409, { error: 'This post has already gone out.' });
    const upd = {};
    if (b.text !== undefined || b.card !== undefined || b.time !== undefined || b.day !== undefined) {
      const next = { ...p, text: b.text ?? p.text, card: b.card ?? p.card, time: b.time ?? p.time, day: b.day ?? p.day };
      if (next.card && !CARD_STYLES.includes(next.card.style)) next.card.style = 'navy';
      const errs = validate(next);
      if (errs.length) return send(res, 400, { error: errs.join('; ') });
      Object.assign(upd, { text: next.text, card: next.card, time: next.time, day: next.day, scheduled_at: scheduledAt(next) });
    }
    if (b.status) {
      if (!['draft', 'changes', 'approved', 'rejected'].includes(b.status)) return send(res, 400, { error: 'bad status' });
      upd.status = b.status;
      if (b.status === 'approved') Object.assign(upd, { attempts: 0, retry_at: null, last_error: null });
    }
    if (b.note !== undefined) upd.note = b.note ? String(b.note).slice(0, 2000) : null;
    if (b.posted) {
      // You posted it yourself. Keep the link only if it points at one of the three sites.
      const link = typeof b.url === 'string' && /^https:\/\/(www\.)?(x\.com|twitter\.com|linkedin\.com|instagram\.com)\/\S+$/.test(b.url.trim()) ? b.url.trim().split('?')[0].slice(0, 500) : null;
      Object.assign(upd, { status: 'published', published_at: new Date(), remote_url: link, remote_id: 'manual', last_error: null, retry_at: null });
      await db.log('info', 'marked as posted by hand', p.id);
    }
    if (b.retry) {
      // Send a failed/missed post again: next minute if its time has passed, otherwise at its time.
      const at = scheduledAt(p) < new Date() ? new Date(Date.now() + 60000) : scheduledAt(p);
      Object.assign(upd, { status: 'approved', attempts: 0, retry_at: null, last_error: null, scheduled_at: at });
    }
    await db.updatePost(p.id, upd);
    return send(res, 200, { post: await db.getPost(p.id) });
  }

  if ((mm = route.match(/^\/posts\/([\w-]+)\/rewrite$/)) && m === 'POST') {
    const p = await postOr404(res, mm[1]);
    if (!p) return;
    if (sent(p)) return send(res, 409, { error: 'This post has already gone out.' });
    const { note = '' } = await readBody(req);
    try { await rewrite(p, note); } catch (e) { return send(res, 502, { error: e.message }); }
    return send(res, 200, { post: await db.getPost(p.id) });
  }

  if ((mm = route.match(/^\/posts\/([\w-]+)\/card\.jpg$/)) && m === 'GET') {
    const p = await postOr404(res, mm[1]);
    if (!p) return;
    if (!p.card) return send(res, 404, { error: 'no card' });
    return send(res, 200, await renderCard(p.card), 'image/jpeg');
  }

  if (route === '/week/approve' && m === 'POST') {
    const { monday } = await readBody(req);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(monday || '')) return send(res, 400, { error: 'monday required' });
    const r = await db.q("UPDATE social_posts SET status = 'approved', attempts = 0, last_error = NULL WHERE status = 'draft' AND day BETWEEN ? AND ?", [monday, addDays(monday, 6)]);
    await db.log('info', `approved ${r.affectedRows} drafts for the week of ${monday}`);
    return send(res, 200, { approved: r.affectedRows });
  }

  if (route === '/draft' && m === 'POST') {
    const { monday } = await readBody(req);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(monday || '')) return send(res, 400, { error: 'monday required' });
    if (!cfg.anthropicKey) return send(res, 400, { error: 'Set ANTHROPIC_API_KEY in .env to draft with Claude.' });
    if (drafting) return send(res, 409, { error: 'Claude is already writing. Give it a minute.' });
    // Runs in the background (it can take a couple of minutes); the page polls /state until it's done.
    drafting = { monday: mondayOf(monday), started: Date.now() };
    draftWeek(drafting.monday)
      .catch((e) => db.log('error', `drafting failed: ${e.message}`))
      .finally(() => { drafting = null; });
    return send(res, 202, { started: true });
  }

  if (route === '/import' && m === 'POST') return send(res, 200, await importQueue());

  if ((mm = route.match(/^\/platforms\/(\w+)\/(resume|check)$/)) && m === 'POST' && PLATFORMS.includes(mm[1])) {
    if (mm[2] === 'resume') {
      await db.setState(`paused_${mm[1]}`, null);
      await db.q("DELETE FROM social_state WHERE k = ?", [`paused_${mm[1]}`]);
      await db.log('info', `${mm[1]} resumed`);
      return send(res, 200, { ok: true });
    }
    try { return send(res, 200, { ok: true, message: await publishers[mm[1]].check() }); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }

  if (route === '/log' && m === 'GET') return send(res, 200, { log: await db.recentLog(150) });

  return send(res, 404, { error: 'not found' });
}

async function oauth(req, res, url) {
  if (url.pathname === '/social/oauth/linkedin/start') {
    if (!authed(req)) return send(res, 401, 'Sign in first.', 'text/plain; charset=utf-8');
    if (!linkedin.canConnect()) return send(res, 400, 'Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in .env first.', 'text/plain; charset=utf-8');
    const state = crypto.randomBytes(16).toString('hex');
    setCookie(req, res, 'lis', state, 600);
    res.writeHead(302, { Location: linkedin.authorizeUrl(state) });
    return res.end();
  }
  if (url.pathname === '/social/oauth/linkedin/callback') {
    if (!authed(req)) return send(res, 401, 'Sign in first.', 'text/plain; charset=utf-8');
    const state = url.searchParams.get('state'), code = url.searchParams.get('code');
    const expected = cookies(req).lis;
    let msg;
    if (url.searchParams.get('error')) msg = `LinkedIn said: ${url.searchParams.get('error_description') || url.searchParams.get('error')}`;
    else if (!state || !expected || !safeEq(state, expected)) msg = 'The sign-in link expired. Try Connect LinkedIn again.';
    else {
      try { await linkedin.exchangeCode(code); await db.log('info', 'LinkedIn connected'); msg = 'ok'; } catch (e) { msg = e.message; }
    }
    setCookie(req, res, 'lis', '', 0);
    res.writeHead(302, { Location: `/social/?linkedin=${encodeURIComponent(msg)}` });
    return res.end();
  }
  if (url.pathname === '/social/oauth/x/start') {
    if (!authed(req)) return send(res, 401, 'Sign in first.', 'text/plain; charset=utf-8');
    if (!x.canConnect()) return send(res, 400, 'Set X_CLIENT_ID and X_CLIENT_SECRET in .env first.', 'text/plain; charset=utf-8');
    const state = crypto.randomBytes(16).toString('hex');
    const { verifier, challenge } = x.pkce();
    setCookie(req, res, 'xs', `${state}.${verifier}`, 600);
    res.writeHead(302, { Location: x.authorizeUrl(state, challenge) });
    return res.end();
  }
  if (url.pathname === '/social/oauth/x/callback') {
    if (!authed(req)) return send(res, 401, 'Sign in first.', 'text/plain; charset=utf-8');
    const state = url.searchParams.get('state'), code = url.searchParams.get('code');
    const [expected, verifier] = (cookies(req).xs || '').split('.');
    let msg;
    if (url.searchParams.get('error')) msg = `X said: ${url.searchParams.get('error_description') || url.searchParams.get('error')}`;
    else if (!state || !expected || !verifier || !safeEq(state, expected)) msg = 'The sign-in link expired. Try Connect X again.';
    else {
      try { await x.exchangeCode(code, verifier); await db.log('info', 'X connected'); msg = 'ok'; } catch (e) { msg = e.message; }
    }
    setCookie(req, res, 'xs', '', 0);
    res.writeHead(302, { Location: `/social/?x=${encodeURIComponent(msg)}` });
    return res.end();
  }
  return send(res, 404, 'not found', 'text/plain');
}

// ── desktop helper API (Authorization: Bearer SOCIAL_AGENT_TOKEN) ─────────
async function agentApi(req, res, url) {
  const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!cfg.agentToken || cfg.agentToken.length < 24) return send(res, 404, { error: 'Set SOCIAL_AGENT_TOKEN (24+ characters) in .env to use the desktop helper.' });
  if (!tok || !safeEq(tok, cfg.agentToken)) {
    if (tooMany(ipOf(req))) return send(res, 429, { error: 'too many attempts' });
    attempts.get(ipOf(req)).push(Date.now());
    return send(res, 401, { error: 'wrong token' });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const b = await readBody(req);
  try {
    if (url.pathname === '/social/agent/poll') return send(res, 200, await agent.poll(b));
    if (url.pathname === '/social/agent/posts/list') return send(res, 200, await agent.list(b));
    if (url.pathname === '/social/agent/posts/create') return send(res, 200, await agent.create(b));
    if (url.pathname === '/social/agent/card-preview') return send(res, 200, await agent.preview(b.card));
    const up = url.pathname.match(/^\/social\/agent\/posts\/([\w-]+)\/update$/);
    if (up) return send(res, 200, await agent.update(up[1], b));
  } catch (e) {
    if (e.code) return send(res, e.code, { error: e.message });
    throw e;
  }
  let mm;
  if ((mm = url.pathname.match(/^\/social\/agent\/posts\/([\w-]+)\/claim$/))) return send(res, 200, { ok: await agent.claim(mm[1]) });
  if ((mm = url.pathname.match(/^\/social\/agent\/posts\/([\w-]+)\/result$/))) return send(res, 200, { ok: await agent.result(mm[1], b) });
  return send(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/social/health') return send(res, 200, { ok: true });
    if (url.pathname.startsWith('/social/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/social/oauth/')) return await oauth(req, res, url);
    if (url.pathname.startsWith('/social/agent/')) return await agentApi(req, res, url);
    if (url.pathname === '/social' ) { res.writeHead(301, { Location: '/social/' }); return res.end(); }
    if (url.pathname === '/social/' || url.pathname === '/social/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; frame-ancestors 'none'",
      });
      return res.end(fs.readFileSync(path.join(PUBLIC, 'index.html')));
    }
    if (url.pathname === '/social/admin.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(PUBLIC, 'admin.js')));
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[social] request failed', e);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
  }
});

async function main() {
  if (!cfg.databaseUrl) throw new Error('DATABASE_URL is not set');
  await db.connect(cfg.databaseUrl);
  await importQueue();
  server.listen(cfg.port, () => console.log(`[social] listening on ${cfg.port}${cfg.dryRun ? ' (DRY RUN: nothing is really posted)' : ''}`));
  setInterval(tick, 60000);
  setInterval(() => importQueue().catch((e) => console.error('[social] import failed', e)), 10 * 60000);
  setInterval(() => maybeDraft().catch((e) => console.error('[social] drafting failed', e)), 5 * 60000);
  setTimeout(tick, 5000);
}
main().catch((e) => { console.error(e); process.exit(1); });
