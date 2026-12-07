// Post rules shared by the importer, the admin page and the drafting assistant, plus the queue-file importer.
import fs from 'node:fs';
import path from 'node:path';
import { SOCIAL_DIR, loadSettings } from './config.mjs';
import { zonedToUtc, jitterMinutes } from './time.mjs';
import * as db from './db.mjs';

export const LIMITS = { x: 280, linkedin: 3000, instagram: 2200 };
export const CARD_STYLES = ['navy', 'white', 'gold'];
export const STATUSES = ['draft', 'changes', 'approved', 'rejected', 'publishing', 'published', 'failed', 'missed'];

// X counts every URL as 23 characters and most emoji as 2; this matches it closely enough to stay under the limit.
export function xLength(text) {
  const urls = text.match(/https?:\/\/\S+/g) || [];
  let t = text;
  for (const u of urls) t = t.replace(u, '');
  let n = urls.length * 23;
  for (const ch of t) n += ch.codePointAt(0) > 0x2fff ? 2 : 1;
  return n;
}

/** Returns a list of problems; empty means the post is fine. */
export function validate(p) {
  const errs = [];
  if (!['linkedin', 'x', 'instagram'].includes(p.platform)) errs.push(`unknown platform "${p.platform}"`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.day || '')) errs.push('day must be YYYY-MM-DD');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time || '')) errs.push('time must be HH:MM');
  if (!p.text || !p.text.trim()) errs.push('text is empty');
  const len = p.platform === 'x' ? xLength(p.text || '') : [...(p.text || '')].length;
  if (LIMITS[p.platform] && len > LIMITS[p.platform]) errs.push(`text is ${len} characters, the limit is ${LIMITS[p.platform]}`);
  if (p.platform === 'instagram') {
    if (!p.card || !p.card.title) errs.push('Instagram posts need an image card title');
    else if (p.card.title.length > 90) errs.push('card title is too long (max 90)');
    if (p.card && p.card.style && !CARD_STYLES.includes(p.card.style)) errs.push(`card style must be one of ${CARD_STYLES.join(', ')}`);
  }
  return errs;
}

export function scheduledAt(p, settings = loadSettings()) {
  const base = zonedToUtc(p.day, p.time, settings.timezone);
  return new Date(base.getTime() + jitterMinutes(p.id, settings.jitterMinutes || 0) * 60000);
}

/**
 * Loads social/queue/*.json. New posts are added; a post already in the database is only touched while it
 * is still a draft (its text can be refreshed), or when the file marks it approved/rejected (approvals
 * given on the review page are synced this way). Anything already published or edited on the admin page wins.
 */
export async function importQueue() {
  const dir = path.join(SOCIAL_DIR, 'queue');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return { added: 0, updated: 0 }; }
  const settings = loadSettings();
  let added = 0, updated = 0, removed = 0;
  const seen = new Set();
  let readAll = true;
  for (const f of files) {
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) {
      await db.log('error', `queue/${f} is not valid JSON: ${e.message}`);
      readAll = false;
      continue;
    }
    for (const p of data.posts || []) {
      seen.add(p.id);
      const errs = validate(p);
      if (errs.length) { await db.log('warn', `queue/${f}: skipped: ${errs.join('; ')}`, p.id); continue; }
      // An explicit "status" in the file wins. Otherwise a NEW post is approved straight away when autoApprove
      // is on (settings.json); posts already in the database keep whatever you set on the admin page.
      const explicit = ['approved', 'rejected', 'draft'].includes(p.status) ? p.status : null;
      const cur = await db.getPost(p.id);
      const row = {
        platform: p.platform, lang: p.lang || 'en', day: p.day, time: p.time,
        scheduled_at: scheduledAt(p, settings), text: p.text, card: p.card || null,
      };
      if (!cur) {
        await db.insertPost({ id: p.id, ...row, status: explicit || (settings.autoApprove ? 'approved' : 'draft'), source: 'file' });
        added++;
      } else if (cur.source === 'file' && ['draft', 'changes'].includes(cur.status)) {
        const changed = cur.text !== p.text || cur.time !== p.time || cur.day !== p.day || JSON.stringify(cur.card) !== JSON.stringify(p.card || null);
        const status = explicit && explicit !== 'draft' ? explicit : cur.status;
        if (changed || status !== cur.status) {
          await db.updatePost(p.id, { ...row, status });
          updated++;
        }
      }
    }
  }
  // A post taken out of its file is removed too, as long as it has not gone out yet. This runs before the
  // auto-approve catch-up below, so posts dropped from a file are never approved by it.
  if (readAll) {
    const stale = await db.q("SELECT id FROM social_posts WHERE source = 'file' AND status IN ('draft','changes','approved','missed')");
    for (const r of stale) {
      if (!seen.has(r.id)) { await db.q("DELETE FROM social_posts WHERE id = ? AND status IN ('draft','changes','approved','missed')", [r.id]); removed++; }
    }
  }

  // When autoApprove is first switched on, approve the upcoming posts that were already waiting (once).
  if (settings.autoApprove && !(await db.getState('auto_approve_backlog_done'))) {
    const r = await db.q("UPDATE social_posts SET status = 'approved' WHERE status = 'draft' AND scheduled_at > ?", [new Date()]);
    await db.setState('auto_approve_backlog_done', true);
    if (r.affectedRows) await db.log('info', `auto-approve switched on: approved ${r.affectedRows} upcoming posts`);
  } else if (!settings.autoApprove && (await db.getState('auto_approve_backlog_done'))) {
    await db.q("DELETE FROM social_state WHERE k = 'auto_approve_backlog_done'"); // so switching it on again catches up again
  }

  if (added || updated || removed) await db.log('info', `queue import: ${added} added, ${updated} updated, ${removed} removed`);
  return { added, updated, removed };
}
