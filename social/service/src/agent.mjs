// The desktop helper (social/desktop) runs on your own PC and posts through a normal browser window where you
// are logged in. It asks this service every few minutes which posts are due, claims one, posts it, and reports back.
// Platforms use it when settings.json has "mode": "desktop" for them.
import { loadSettings, PLATFORMS, PLATFORM_NAMES, cfg } from './config.mjs';
import * as db from './db.mjs';
import { saveCard } from './cards.mjs';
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
