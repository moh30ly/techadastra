// X (Twitter): POST /2/tweets with OAuth 1.0a user-context signing.
import crypto from 'node:crypto';
import { cfg } from '../config.mjs';
import { call } from './common.mjs';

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

export const configured = () => !!(cfg.x.apiKey && cfg.x.apiSecret && cfg.x.accessToken && cfg.x.accessSecret);
export const missing = () => Object.entries({ X_API_KEY: cfg.x.apiKey, X_API_SECRET: cfg.x.apiSecret, X_ACCESS_TOKEN: cfg.x.accessToken, X_ACCESS_SECRET: cfg.x.accessSecret }).filter(([, v]) => !v).map(([k]) => k);

export async function publish(post) {
  const url = `${cfg.x.base}/2/tweets`;
  const { body } = await call(url, {
    method: 'POST',
    headers: { Authorization: oauthHeader('POST', url), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: post.text }),
  }, 'X');
  const id = body?.data?.id;
  return { id, url: id ? `https://x.com/${cfg.x.handle}/status/${id}` : null };
}

/** Read-only check that the keys work. */
export async function check() {
  const url = `${cfg.x.base}/2/users/me`;
  const { body } = await call(url, { headers: { Authorization: oauthHeader('GET', url) } }, 'X');
  return `signed in as @${body?.data?.username}`;
}
