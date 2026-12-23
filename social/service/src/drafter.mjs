// Writes next week's posts with Claude, from social/brand.md and settings.json. They wait for approval unless autoApprove is on.
import Anthropic from '@anthropic-ai/sdk';
import { cfg, loadSettings, loadBrand, PLATFORM_NAMES } from './config.mjs';
import * as db from './db.mjs';
import { addDays, weekdayOf, utcToZoned } from './time.mjs';
import { validate, scheduledAt, LIMITS, CARD_STYLES } from './posts.mjs';

const POST_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    lang: { type: 'string', enum: ['en', 'tr', 'de'] },
    text: { type: 'string' },
    card_title: { type: 'string', description: 'Instagram only; empty string for other networks' },
    card_sub: { type: 'string', description: 'Instagram only; empty string for other networks' },
    card_style: { type: 'string', enum: ['navy', 'white', 'gold', ''] },
  },
  required: ['id', 'lang', 'text', 'card_title', 'card_sub', 'card_style'],
  additionalProperties: false,
};
const OUTPUT = {
  type: 'json_schema',
  schema: { type: 'object', properties: { posts: { type: 'array', items: POST_SCHEMA } }, required: ['posts'], additionalProperties: false },
};

const SYSTEM = `You write social media posts for a company, following its brief exactly.
Write like a real person on the company's team: natural, specific, varied in rhythm and opening words. Never sound like a template.
Vary formats across the week: practical tips, short opinions, questions to the audience, mini how-tos, and occasionally what the company offers.
Do not repeat topics or phrasings from the recent posts you are shown.
Respect every network's length limit: X ${LIMITS.x} characters (count carefully, URLs count as 23), LinkedIn up to about 1300 characters works best, Instagram captions under about 600 characters.
Return one entry for every slot id you are given, using that exact id.`;

function client() {
  if (!cfg.anthropicKey) throw new Error('ANTHROPIC_API_KEY is not set, so drafts cannot be written automatically');
  return new Anthropic({ apiKey: cfg.anthropicKey, timeout: 8 * 60 * 1000, maxRetries: 1 }); // fail visibly instead of hanging
}

async function ask(prompt, settings) {
  const msg = await client().beta.messages.stream({
    model: settings.drafting?.model || 'claude-opus-5-5',
    max_tokens: 64000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: settings.drafting?.effort || 'medium', format: OUTPUT },
    system: SYSTEM,
    messages: [{ role: 'user', content: prompt }],
  }).finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error(`Claude declined to write these posts (${msg.stop_details?.category || 'no category'})`);
  if (msg.stop_reason === 'max_tokens') throw new Error('the reply was cut off (max_tokens)');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text).posts;
}

/** The posting slots for `days` days starting `start`, from settings.json. */
export function slotsFor(start, settings = loadSettings(), days = 7) {
  const slots = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    const weekend = [0, 6].includes(weekdayOf(day));
    for (const [platform, s] of Object.entries(settings.platforms)) {
      for (const time of (weekend ? s.weekend : s.weekday) || []) {
        slots.push({ id: `${platform === 'instagram' ? 'ig' : platform === 'linkedin' ? 'li' : 'x'}-${day}-${time.replace(':', '')}`, platform, day, time });
      }
    }
  }
  return slots;
}

async function context() {
  const recent = await db.q("SELECT platform, lang, text FROM social_posts WHERE status IN ('approved','published','publishing') ORDER BY scheduled_at DESC LIMIT 60");
  const feedback = await db.q("SELECT platform, text, status, note FROM social_posts WHERE status IN ('changes','rejected') AND updated_at > NOW() - INTERVAL 60 DAY ORDER BY updated_at DESC LIMIT 20");
  return {
    recent: recent.map((r) => `- [${r.platform}/${r.lang}] ${r.text.replace(/\s+/g, ' ').slice(0, 220)}`).join('\n') || '(none yet)',
    feedback: feedback.map((r) => `- ${r.status === 'rejected' ? 'REJECTED' : 'ASKED TO CHANGE'} [${r.platform}] "${r.text.replace(/\s+/g, ' ').slice(0, 160)}"${r.note ? ` Owner's note: ${r.note}` : ''}`).join('\n') || '(none)',
  };
}

const toPost = (slot, d) => ({
  ...slot,
  lang: d.lang,
  text: d.text.trim(),
  card: slot.platform === 'instagram' ? { style: CARD_STYLES.includes(d.card_style) ? d.card_style : 'navy', title: d.card_title.trim(), sub: d.card_sub.trim() } : null,
});

/** Drafts every empty slot of the week starting `monday`. Returns how many drafts were added. */
export const draftWeek = (monday) => draftDays(monday, 7);

/** Drafts every empty, still-upcoming slot in the `days` days starting `start`. Returns how many drafts were added. */
export async function draftDays(start, days = 7) {
  const settings = loadSettings();
  const soon = Date.now() + 20 * 60 * 1000;
  const all = slotsFor(start, settings, days).filter((s) => new Date(scheduledAt({ ...s, id: s.id }, { ...settings, jitterMinutes: 0 })).getTime() > soon);
  const taken = new Set((await db.q('SELECT platform, day, time FROM social_posts WHERE day BETWEEN ? AND ?', [start, addDays(start, days - 1)])).map((r) => `${r.platform} ${r.day} ${r.time}`));
  const slots = all.filter((s) => !taken.has(`${s.platform} ${s.day} ${s.time}`));
  if (!slots.length) return 0;
  const monday = start;
  const ctx = await context();
  const brief = loadBrand();
  const prompt = `<brief>\n${brief}\n</brief>

<languages>${settings.languages}</languages>

<recent_posts>\n${ctx.recent}\n</recent_posts>

<owner_feedback>\nLearn from these: avoid what was rejected, apply the notes.\n${ctx.feedback}\n</owner_feedback>

Write one post for each of these slots (from ${monday}; times are ${settings.timezone}). Instagram slots also need card_title, card_sub and card_style; leave those as empty strings for LinkedIn and X.
${slots.map((s) => `${s.id}: ${PLATFORM_NAMES[s.platform]}, ${s.day} (${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekdayOf(s.day)]}) ${s.time}`).join('\n')}`;

  let drafts = await ask(prompt, settings);
  let byId = new Map(drafts.map((d) => [d.id, d]));
  // One repair round for anything missing or invalid (usually an X post that came out too long).
  const bad = slots.filter((s) => !byId.has(s.id) || validate(toPost(s, byId.get(s.id))).length);
  if (bad.length) {
    const fixPrompt = `${prompt}\n\nYou already wrote most of the week. Rewrite ONLY these slots, fixing the problems listed:\n${bad
      .map((s) => `${s.id}: ${byId.has(s.id) ? validate(toPost(s, byId.get(s.id))).join('; ') + `\nPrevious text: ${byId.get(s.id).text}` : 'missing'}`)
      .join('\n')}`;
    for (const d of await ask(fixPrompt, settings)) byId.set(d.id, d);
  }

  let added = 0;
  for (const s of slots) {
    const d = byId.get(s.id);
    if (!d) continue;
    const post = toPost(s, d);
    const errs = validate(post);
    if (errs.length) { await db.log('warn', `draft dropped: ${errs.join('; ')}`, s.id); continue; }
    await db.insertPost({ ...post, scheduled_at: scheduledAt(post, settings), status: settings.autoApprove ? 'approved' : 'draft', source: 'claude' });
    added++;
  }
  await db.log('info', `drafted ${added} posts from ${monday}`);
  return added;
}

/** Rewrites one post following the owner's note; the post goes back to "draft". */
export async function rewrite(post, note) {
  const settings = loadSettings();
  const prompt = `<brief>\n${loadBrand()}\n</brief>

Rewrite this ${PLATFORM_NAMES[post.platform]} post (slot id ${post.id}) following the owner's note. Keep the language (${post.lang}) unless the note says otherwise.
Owner's note: ${note || '(no note, just make it better)'}
Current text:\n${post.text}${post.card ? `\nCurrent card: title "${post.card.title}", subtitle "${post.card.sub}", style ${post.card.style}` : ''}

Return exactly one entry with id ${post.id}.${post.platform === 'instagram' ? ' Include card_title, card_sub and card_style.' : ' Leave the card fields as empty strings.'}`;
  const [d] = await ask(prompt, settings);
  if (!d) throw new Error('no rewrite came back');
  const next = toPost({ id: post.id, platform: post.platform, day: post.day, time: post.time }, d);
  const errs = validate(next);
  if (errs.length) throw new Error(`the rewrite was not usable: ${errs.join('; ')}`);
  await db.updatePost(post.id, { text: next.text, lang: next.lang, card: next.card, status: settings.autoApprove ? 'approved' : 'draft', note: null });
  await db.log('info', 'rewritten by Claude', post.id);
}

/** Called every few minutes: once a day, fills every empty slot in the next `daysAhead` days (default 7). */
export async function maybeDraft(now = new Date()) {
  if (!cfg.anthropicKey) return;
  const settings = loadSettings();
  const z = utcToZoned(now, settings.timezone);
  if ((await db.getState('drafted_day')) === z.day) return;
  await db.setState('drafted_day', z.day); // set first so a failure doesn't retry every few minutes
  try { await draftDays(z.day, settings.drafting?.daysAhead || 7); } catch (e) { await db.log('error', `daily drafting failed: ${e.message}`); }
}
