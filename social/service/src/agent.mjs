// The desktop helper (social/desktop) runs on your own PC and posts through a normal browser window where you
// are logged in. It asks this service every few minutes which posts are due, claims one, posts it, and reports back.
// Platforms use it when settings.json has "mode": "desktop" for them.
import { loadSettings, PLATFORMS, PLATFORM_NAMES, cfg } from './config.mjs';
import * as db from './db.mjs';
import { saveCard, renderCard } from './cards.mjs';
import crypto from 'node:crypto';
import { validate, scheduledAt, CARD_STYLES } from './posts.mjs';
import { utcToZoned } from './time.mjs';

export const isDesktop = (p, settings = loadSettings()) => settings.platforms[p]?.mode === 'desktop';
export const desktopPlatforms = (settings = loadSettings()) => PLATFORMS.filter((p) => isDesktop(p, settings));
export const windowHours = (settings = loadSettings()) => settings.desktopWindowHours || 12;

async function postedToday(platform, day) {
  const r = await db.q("SELECT COUNT(*) n FROM social_posts WHERE platform = ? AND day = ? AND status IN ('published','publishing') AND (remote_url IS NULL OR remote_url <> 'dry-run')", [platform, day]);
  return Number(r[0].n);
}

/** The helper checks in: store what it told us, and hand it at most one due post per platform. */
export async function poll(body = {}) {
  const settings = loadSettings();
  const status = {};
  for (const p of PLATFORMS) {
    const s = body.status?.[p];
    if (s && typeof s === 'object') status[p] = { state: String(s.state || '').slice(0, 30), message: String(s.message || '').slice(0, 300) };
  }
  await db.setState('agent_seen', { at: Date.now(), version: String(body.version || '').slice(0, 20), status });

  // A post the helper claimed but never reported on: we can't know if it went out, so ask a person to look.
  await db.q("UPDATE social_posts SET status = 'failed', last_error = 'The desktop helper stopped before reporting back. Check the profile: it may or may not have gone out.' WHERE status = 'publishing' AND platform IN (?) AND updated_at < ?",
    [desktopPlatforms(settings).length ? desktopPlatforms(settings) : ['-'], new Date(Date.now() - 30 * 60000)]);

  const now = new Date();
  const since = new Date(now.getTime() - windowHours(settings) * 3600e3);
  const today = utcToZoned(now, settings.timezone).day;
  const out = [];
  for (const p of desktopPlatforms(settings)) {
    if (status[p]?.state === 'needs-login') continue; // nothing to do until you log in again
    const cap = settings.platforms[p]?.perDay;
    if (cap && (await postedToday(p, today)) >= cap) continue;
    const [row] = await db.q("SELECT * FROM social_posts WHERE platform = ? AND status = 'approved' AND scheduled_at <= ? AND scheduled_at > ? AND (retry_at IS NULL OR retry_at <= ?) ORDER BY scheduled_at LIMIT 1", [p, now, since, now]);
    if (!row) continue;
    const post = { id: row.id, platform: p, text: row.text };
    if (p === 'instagram') {
      const card = typeof row.card === 'string' ? JSON.parse(row.card) : row.card;
      if (!card) continue;
      post.imageUrl = `${cfg.publicUrl}/social-media/${await saveCard(row.id, card)}`;
    }
    out.push(post);
  }
  return { posts: out, dryRun: cfg.dryRun, pollSeconds: 300 };
}

export async function claim(id) {
  const p = await db.getPost(id);
  if (!p || !isDesktop(p.platform)) return false;
  return db.claim(id, 'approved', 'publishing');
}

/** result: { ok, url, error, kind: 'login' | 'failed' | 'unsure' } */
export async function result(id, r = {}) {
  const p = await db.getPost(id);
  if (!p || p.status !== 'publishing') return false;
  const name = PLATFORM_NAMES[p.platform];
  if (r.ok) {
    const url = typeof r.url === 'string' && /^https:\/\/(www\.)?(x\.com|twitter\.com|linkedin\.com|instagram\.com)\//.test(r.url) ? r.url.slice(0, 500) : null;
    await db.updatePost(id, { status: 'published', published_at: new Date(), remote_url: cfg.dryRun ? 'dry-run' : url, remote_id: 'desktop', last_error: null, attempts: p.attempts + 1 });
    await db.log('info', `${cfg.dryRun ? 'DRY RUN: ' : ''}posted to ${name} by the desktop helper ${url || ''}`, id);
    return true;
  }
  const error = String(r.error || 'unknown error').slice(0, 1000);
  if (r.kind === 'login') {
    // Not your post's fault: it goes out once you log in again (if still within the day's window).
    await db.updatePost(id, { status: 'approved', last_error: `${name} needs you to log in again on the PC (run login.bat). ${error}` });
  } else {
    await db.updatePost(id, { status: 'failed', last_error: r.kind === 'unsure' ? `Check ${name}: the helper pressed Post but could not confirm it went out. ${error}` : error, attempts: p.attempts + 1 });
  }
  await db.log('error', `desktop helper, ${name}: ${error}`, id);
  return true;
}

// ── used by the Adastra Social Publisher app (social/publisher-app) ─────────
const sentAlready = (p) => ['published', 'publishing'].includes(p.status) && p.remote_url !== 'dry-run';
const cleanCard = (c) => (c && typeof c === 'object' ? { title: String(c.title || '').slice(0, 90), sub: String(c.sub || '').slice(0, 120), style: CARD_STYLES.includes(c.style) ? c.style : 'navy' } : null);

export async function list({ from, to } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) throw Object.assign(new Error('from/to required'), { code: 400 });
  const settings = loadSettings();
  return { posts: await db.listPosts({ from, to }), timezone: settings.timezone, perDay: Object.fromEntries(Object.entries(settings.platforms).map(([k, v]) => [k, v.perDay])), today: utcToZoned(new Date(), settings.timezone).day };
}

export async function create(b = {}) {
  const post = { id: `app-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`, platform: b.platform, lang: String(b.lang || 'en').slice(0, 8), day: b.day, time: b.time, text: String(b.text || ''), card: b.platform === 'instagram' ? cleanCard(b.card) : null };
  const errs = validate(post);
  if (errs.length) throw Object.assign(new Error(errs.join('; ')), { code: 400 });
  await db.insertPost({ ...post, scheduled_at: b.now ? new Date() : scheduledAt(post), status: 'approved', source: 'app' });
  await db.log('info', `added from the publisher app${b.now ? ' (post now)' : ''}`, post.id);
  return { post: await db.getPost(post.id) };
}

export async function update(id, b = {}) {
  const p = await db.getPost(id);
  if (!p) throw Object.assign(new Error('not found'), { code: 404 });
  if (sentAlready(p)) throw Object.assign(new Error('This post has already gone out.'), { code: 409 });
  const upd = {};
  if (b.text !== undefined || b.day !== undefined || b.time !== undefined || b.card !== undefined) {
    const card = typeof p.card === 'string' ? JSON.parse(p.card) : p.card;
    const next = { ...p, text: b.text ?? p.text, day: b.day ?? p.day, time: b.time ?? p.time, card: b.card !== undefined ? cleanCard(b.card) : card };
    const errs = validate(next);
    if (errs.length) throw Object.assign(new Error(errs.join('; ')), { code: 400 });
    Object.assign(upd, { text: next.text, day: next.day, time: next.time, card: next.card, scheduled_at: scheduledAt(next) });
  }
  if (b.status) {
    if (!['approved', 'rejected'].includes(b.status)) throw Object.assign(new Error('bad status'), { code: 400 });
    Object.assign(upd, { status: b.status, attempts: 0, retry_at: null, last_error: null });
  }
  if (b.now) Object.assign(upd, { status: 'approved', scheduled_at: new Date(), attempts: 0, retry_at: null, last_error: null });
  if (b.posted) Object.assign(upd, { status: 'published', published_at: new Date(), remote_id: 'manual', last_error: null });
  await db.updatePost(id, upd);
  return { post: await db.getPost(id) };
}

export async function preview(card) {
  const jpg = await renderCard(cleanCard(card) || { title: ' ', sub: '', style: 'navy' });
  return { dataUrl: `data:image/jpeg;base64,${jpg.toString('base64')}` };
}
