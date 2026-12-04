// Publishes approved posts when they are due. Runs every minute.
import { cfg, loadSettings, PLATFORMS, PLATFORM_NAMES } from './config.mjs';
import * as db from './db.mjs';
import { utcToZoned } from './time.mjs';
import * as x from './publishers/x.mjs';
import * as linkedin from './publishers/linkedin.mjs';
import * as instagram from './publishers/instagram.mjs';
import { saveCard } from './cards.mjs';

export const publishers = { x, linkedin, instagram };
const MAX_ATTEMPTS = 3;

export async function platformStatus() {
  const out = {};
  for (const p of PLATFORMS) {
    const pub = publishers[p];
    const paused = await db.getState(`paused_${p}`);
    out[p] = {
      name: PLATFORM_NAMES[p],
      configured: await pub.configured(),
      missing: await pub.missing(),
      paused,
      token: pub.tokenInfo ? await pub.tokenInfo() : null,
      canConnect: p === 'linkedin' ? linkedin.canConnect() : undefined,
    };
  }
  return out;
}

async function publishedToday(platform, day) {
  const r = await db.q("SELECT COUNT(*) n FROM social_posts WHERE platform = ? AND day = ? AND status = 'published' AND (remote_url IS NULL OR remote_url <> 'dry-run')", [platform, day]);
  return Number(r[0].n);
}

export async function publishOne(post) {
  const settings = loadSettings();
  if (!(await db.claim(post.id, 'approved', 'publishing'))) return; // already taken
  try {
    const cap = settings.platforms[post.platform]?.perDay;
    if (cap && (await publishedToday(post.platform, post.day)) >= cap) {
      await db.updatePost(post.id, { status: 'missed', last_error: `daily limit of ${cap} ${PLATFORM_NAMES[post.platform]} posts already reached` });
      await db.log('warn', 'skipped: daily limit reached', post.id);
      return;
    }
    let result;
    if (cfg.dryRun) {
      if (post.platform === 'instagram') await saveCard(post.id, post.card); // still exercise the image
      result = { id: null, url: null };
      await db.log('info', `DRY RUN: would have posted to ${PLATFORM_NAMES[post.platform]}`, post.id);
    } else {
      result = await publishers[post.platform].publish(post);
      await db.log('info', `posted to ${PLATFORM_NAMES[post.platform]} ${result.url || result.id || ''}`, post.id);
    }
    await db.updatePost(post.id, {
      status: 'published', published_at: new Date(), remote_id: result.id, remote_url: cfg.dryRun ? 'dry-run' : result.url,
      last_error: null, attempts: post.attempts + 1,
    });
  } catch (e) {
    const attempts = post.attempts + 1;
    const kind = e.kind || 'temp';
    if (kind === 'auth') {
      // Keys rejected: stop trying this network until someone fixes them and presses Resume.
      await db.setState(`paused_${post.platform}`, { since: Date.now(), reason: e.message });
      await db.updatePost(post.id, { status: 'approved', last_error: e.message, attempts });
      await db.log('error', `${PLATFORM_NAMES[post.platform]} paused: ${e.message}`, post.id);
    } else if (kind === 'bad' || attempts >= MAX_ATTEMPTS) {
      await db.updatePost(post.id, { status: 'failed', last_error: e.message, attempts });
      await db.log('error', `failed: ${e.message}`, post.id);
    } else {
      const wait = (kind === 'rate' ? 30 : 10) * attempts;
      await db.updatePost(post.id, { status: 'approved', last_error: e.message, attempts, retry_at: new Date(Date.now() + wait * 60000) });
      await db.log('warn', `will retry in ${wait} min: ${e.message}`, post.id);
    }
  }
}

let running = false;
export async function tick(now = new Date()) {
  if (running) return;
  running = true;
  try {
    const settings = loadSettings();
    // Posts that were due long ago (e.g. the server was off) are not sent late in a burst.
    const missedBefore = new Date(now.getTime() - (settings.missedAfterMinutes || 180) * 60000);
    const late = await db.q("SELECT id FROM social_posts WHERE status = 'approved' AND scheduled_at < ? AND (retry_at IS NULL OR retry_at < ?)", [missedBefore, missedBefore]);
    for (const r of late) {
      await db.updatePost(r.id, { status: 'missed', last_error: 'was not sent in time (server off, network paused or keys missing)' });
      await db.log('warn', 'marked missed: too late to send', r.id);
    }
    // A crash mid-publish leaves "publishing" behind; give those back after 15 minutes.
    await db.q("UPDATE social_posts SET status = 'approved' WHERE status = 'publishing' AND updated_at < ?", [new Date(now.getTime() - 15 * 60000)]);

    const due = await db.q("SELECT * FROM social_posts WHERE status = 'approved' AND scheduled_at <= ? AND (retry_at IS NULL OR retry_at <= ?) ORDER BY scheduled_at LIMIT 10", [now, now]);
    for (const row of due) {
      const post = { ...row, card: typeof row.card === 'string' ? JSON.parse(row.card) : row.card };
      if (await db.getState(`paused_${post.platform}`)) continue;
      if (!cfg.dryRun && !(await publishers[post.platform].configured())) continue; // waits; becomes "missed" if never set up
      await publishOne(post);
    }

    if (!cfg.dryRun) {
      try { await instagram.refreshToken(); } catch (e) { await db.log('warn', `Instagram token refresh failed: ${e.message}`); }
    }
  } catch (e) {
    console.error('[social] tick failed', e);
  } finally {
    running = false;
  }
}

export const todayInZone = () => utcToZoned(new Date(), loadSettings().timezone).day;
