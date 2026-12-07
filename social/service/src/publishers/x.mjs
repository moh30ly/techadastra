// X (Twitter): POST /2/tweets as @techadastra.
// Apps made since 1 Dec 2026 must use OAuth 2.0: X_CLIENT_ID/X_CLIENT_SECRET plus the Connect X button. The access
// token lasts 2 hours and is renewed with the refresh token (X hands out a new refresh token every time).
// Older apps can still use the four OAuth 1.0a keys; that path is used when X_CLIENT_ID is not set.
import crypto from 'node:crypto';
import { cfg } from '../config.mjs';
import * as db from '../db.mjs';
import { call, PublishError } from './common.mjs';

export const SCOPES = 'tweet.read tweet.write users.read offline.access';
export const redirectUri = () => `${cfg.publicUrl}/social/oauth/x/callback`;
const oauth2 = () => !!cfg.x.clientId;
export const canConnect = () => !!(cfg.x.clientId && cfg.x.clientSecret);
const basic = () => 'Basic ' + Buffer.from(`${encodeURIComponent(cfg.x.clientId)}:${encodeURIComponent(cfg.x.clientSecret)}`).toString('base64');

export function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

export function authorizeUrl(state, challenge) {
  const u = new URL(`${cfg.x.authBase}/i/oauth2/authorize`);
  u.search = new URLSearchParams({ response_type: 'code', client_id: cfg.x.clientId, redirect_uri: redirectUri(), scope: SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  return u.toString();
}

async function tokenCall(params, what) {
  const { body } = await call(`${cfg.x.base}/2/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic() },
    body: new URLSearchParams({ ...params, client_id: cfg.x.clientId }),
  }, what);
  const t = { access_token: body.access_token, refresh_token: body.refresh_token || null, expires_at: Date.now() + (body.expires_in || 7200) * 1000 };
  await db.setState('x_token', t);
  return t;
}

export async function exchangeCode(code, verifier) {
  const t = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: verifier }, 'X sign-in');
  await db.q("DELETE FROM social_state WHERE k = 'paused_x'"); // a fresh connection ends a pause
  return t;
}

// One refresh at a time: each refresh token works once, so two at once would lock us out.
let refreshing = null;
export async function token() {
  const t = await db.getState('x_token');
  if (!t?.access_token) return null;
  if (Date.now() < t.expires_at - 5 * 60e3) return t.access_token;
  if (!t.refresh_token) throw new PublishError('X access ran out; press Connect X again', 'auth');
  refreshing ||= tokenCall({ grant_type: 'refresh_token', refresh_token: t.refresh_token }, 'X token refresh')
    .catch((e) => { throw e.kind === 'bad' ? new PublishError(`${e.message} (press Connect X again)`, 'auth') : e; })
    .finally(() => { refreshing = null; });
  return (await refreshing).access_token;
}

export async function tokenInfo() {
  if (!oauth2()) return { source: 'OAuth 1.0a keys from .env', expiresAt: null, refreshable: false };
  const t = await db.getState('x_token');
  return t?.access_token ? { source: 'OAuth 2.0 (Connect X)', expiresAt: null, refreshable: !!t.refresh_token } : null;
}

async function authHeader(method, url) {
  if (!oauth2()) return oauthHeader(method, url);
  const tok = await token();
  if (!tok) throw new PublishError('X is not connected (press Connect X)', 'auth');
  return `Bearer ${tok}`;
}

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function oauthHeader(method, url, c = cfg.x, extra = {}) {
  const u = new URL(url);
  const oauth = {
    oauth_consumer_key: c.apiKey,
    oauth_nonce: extra.nonce || crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: extra.timestamp || String(Math.floor(Date.now() / 1000)),
    oauth_token: c.accessToken,
    oauth_version: '1.0',
  };
  // JSON bodies are not part of the signature; query parameters are.
  const params = [...Object.entries(oauth), ...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1));
  const base = [method.toUpperCase(), enc(u.origin + u.pathname), enc(params.map(([k, v]) => `${k}=${v}`).join('&'))].join('&');
  const key = `${enc(c.apiSecret)}&${enc(c.accessSecret)}`;
  oauth.oauth_signature = crypto.createHmac('sha1', key).update(base).digest('base64');
  return 'OAuth ' + Object.entries(oauth).map(([k, v]) => `${enc(k)}="${enc(v)}"`).join(', ');
}

export const configured = async () => oauth2()
  ? !!(cfg.x.clientSecret && (await db.getState('x_token'))?.access_token)
  : !!(cfg.x.apiKey && cfg.x.apiSecret && cfg.x.accessToken && cfg.x.accessSecret);
export const missing = async () => {
  if (oauth2()) return [!cfg.x.clientSecret && 'X_CLIENT_SECRET', !(await db.getState('x_token'))?.access_token && 'an X connection (Connect X button)'].filter(Boolean);
  const m = Object.entries({ X_API_KEY: cfg.x.apiKey, X_API_SECRET: cfg.x.apiSecret, X_ACCESS_TOKEN: cfg.x.accessToken, X_ACCESS_SECRET: cfg.x.accessSecret }).filter(([, v]) => !v).map(([k]) => k);
  return m.length === 4 ? ['X_CLIENT_ID', 'X_CLIENT_SECRET', 'an X connection (Connect X button)'] : m;
};

// Which sign-in method is in use, shown on the admin page so a wrong setup is easy to spot.
export const mode = () => (oauth2() ? 'OAuth 2.0' : 'OAuth 1.0a keys');

// OAuth 2.0: if X rejects a token that should still be valid, renew it once and try again.
async function xcall(method, url, opts = {}) {
  const label = `X (${mode()})`;
  const go = async () => call(url, { method, ...opts, headers: { ...(opts.headers || {}), Authorization: await authHeader(method, url) } }, label);
  try { return await go(); } catch (e) {
    if (!oauth2() || e.kind !== 'auth' || !String(e.message).includes('HTTP 401')) throw e;
    const t = await db.getState('x_token');
    if (!t?.refresh_token) throw e;
    await db.setState('x_token', { ...t, expires_at: 0 });
    return go();
  }
}

export async function publish(post) {
  const { body } = await xcall('POST', `${cfg.x.base}/2/tweets`, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: post.text }),
  });
  const id = body?.data?.id;
  return { id, url: id ? `https://x.com/${cfg.x.handle}/status/${id}` : null };
}

/** Read-only check that the connection works. */
export async function check() {
  const { body } = await xcall('GET', `${cfg.x.base}/2/users/me`);
  return `signed in as @${body?.data?.username} (${mode()})`;
}
