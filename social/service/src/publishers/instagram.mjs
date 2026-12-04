// Instagram: content publishing API. Every post is an image; Instagram downloads it from our public URL.
import { cfg } from '../config.mjs';
import * as db from '../db.mjs';
import { call, PublishError } from './common.mjs';
import { saveCard } from '../cards.mjs';

const api = (p) => `${cfg.instagram.base}/${cfg.instagram.version}/${p}`;

export async function token() {
  const t = await db.getState('instagram_token');
  return t?.access_token || cfg.instagram.accessToken || null;
}
export async function tokenInfo() {
  const t = await db.getState('instagram_token');
  if (t?.access_token) return { source: 'refreshed', expiresAt: t.expires_at || null, refreshable: true };
  if (cfg.instagram.accessToken) return { source: 'env', expiresAt: null, refreshable: cfg.instagram.base.includes('graph.instagram.com') };
  return null;
}

/** Long-lived Instagram Login tokens last 60 days and can be refreshed once they are a day old. */
export async function refreshToken() {
  if (!cfg.instagram.base.includes('graph.instagram.com')) return;
  const tok = await token();
  if (!tok) return;
  const t = await db.getState('instagram_token');
  if (t?.refreshed_at && Date.now() - t.refreshed_at < 7 * 864e5) return; // weekly is plenty
  const { body } = await call(`${cfg.instagram.base}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(tok)}`, {}, 'Instagram refresh');
  await db.setState('instagram_token', { access_token: body.access_token, expires_at: body.expires_in ? Date.now() + body.expires_in * 1000 : null, refreshed_at: Date.now() });
  await db.log('info', 'Instagram access token refreshed');
}

export const configured = async () => !!(cfg.instagram.userId && (await token()));
export const missing = async () => [!cfg.instagram.userId && 'IG_USER_ID', !(await token()) && 'IG_ACCESS_TOKEN'].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function publish(post, { pollMs = 3000 } = {}) {
  const tok = await token();
  if (!tok) throw new PublishError('Instagram token missing', 'auth');
  const file = await saveCard(post.id, post.card);
  const imageUrl = `${cfg.publicUrl}/social-media/${file}`;
  const form = (o) => new URLSearchParams({ ...o, access_token: tok });

  const { body: created } = await call(api(`${cfg.instagram.userId}/media`), { method: 'POST', body: form({ image_url: imageUrl, caption: post.text }) }, 'Instagram media');
  const creationId = created.id;
  for (let i = 0; i < 20; i++) {
    const { body: st } = await call(api(`${creationId}?fields=status_code,status&access_token=${encodeURIComponent(tok)}`), {}, 'Instagram status');
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new PublishError(`Instagram could not process the image (${st.status || st.status_code}). Image: ${imageUrl}`, 'bad');
    if (i === 19) throw new PublishError('Instagram is still processing the image; will retry', 'temp');
    await sleep(pollMs);
  }
  const { body: pub } = await call(api(`${cfg.instagram.userId}/media_publish`), { method: 'POST', body: form({ creation_id: creationId }) }, 'Instagram publish');
  let url = null;
  try {
    const { body: m } = await call(api(`${pub.id}?fields=permalink&access_token=${encodeURIComponent(tok)}`), {}, 'Instagram permalink');
    url = m.permalink || null;
  } catch {}
  return { id: pub.id, url };
}

export async function check() {
  const tok = await token();
  if (!tok) throw new PublishError('Instagram token missing', 'auth');
  const { body } = await call(api(`${cfg.instagram.userId}?fields=username&access_token=${encodeURIComponent(tok)}`), {}, 'Instagram');
  return `connected to @${body.username}`;
}
