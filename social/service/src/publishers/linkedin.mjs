// LinkedIn: posts as the company page through the Posts API (Community Management API access needed).
import { cfg } from '../config.mjs';
import * as db from '../db.mjs';
import { call, PublishError } from './common.mjs';

export const SCOPES = 'r_organization_social w_organization_social';
export const redirectUri = () => `${cfg.publicUrl}/social/oauth/linkedin/callback`;

export async function token() {
  const t = await db.getState('linkedin_token');
  if (t?.access_token) {
    // Refresh a week before expiry when LinkedIn gave us a refresh token (only some apps get one).
    if (t.refresh_token && t.expires_at && Date.now() > t.expires_at - 7 * 864e5 && (!t.refresh_expires_at || Date.now() < t.refresh_expires_at)) {
      try { return (await refresh(t)).access_token; } catch (e) { await db.log('warn', `LinkedIn token refresh failed: ${e.message}`); }
    }
    return t.access_token;
  }
  return cfg.linkedin.accessToken || null;
}

export async function tokenInfo() {
  const t = await db.getState('linkedin_token');
  if (t?.access_token) return { source: 'connected', expiresAt: t.expires_at || null, refreshable: !!t.refresh_token };
  if (cfg.linkedin.accessToken) return { source: 'env', expiresAt: null, refreshable: false };
  return null;
}

async function saveToken(body) {
  const now = Date.now();
  const t = {
    access_token: body.access_token,
    expires_at: body.expires_in ? now + body.expires_in * 1000 : null,
    refresh_token: body.refresh_token || null,
    refresh_expires_at: body.refresh_token_expires_in ? now + body.refresh_token_expires_in * 1000 : null,
  };
  await db.setState('linkedin_token', t);
  return t;
}

export async function exchangeCode(code) {
  const { body } = await call(`${cfg.linkedin.authBase}/oauth/v2/accessToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), client_id: cfg.linkedin.clientId, client_secret: cfg.linkedin.clientSecret }),
  }, 'LinkedIn token');
  return saveToken(body);
}

async function refresh(t) {
  const { body } = await call(`${cfg.linkedin.authBase}/oauth/v2/accessToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: cfg.linkedin.clientId, client_secret: cfg.linkedin.clientSecret }),
  }, 'LinkedIn refresh');
  return saveToken({ refresh_token: t.refresh_token, ...body });
}

export function authorizeUrl(state) {
  const u = new URL(`${cfg.linkedin.authBase}/oauth/v2/authorization`);
  u.search = new URLSearchParams({ response_type: 'code', client_id: cfg.linkedin.clientId, redirect_uri: redirectUri(), state, scope: SCOPES }).toString();
  return u.toString();
}

export const canConnect = () => !!(cfg.linkedin.clientId && cfg.linkedin.clientSecret);
export const configured = async () => !!(cfg.linkedin.orgId && (await token()));
export const missing = async () => [!cfg.linkedin.orgId && 'LINKEDIN_ORG_ID', !(await token()) && 'a LinkedIn connection (Connect LinkedIn button)'].filter(Boolean);

// LinkedIn's "little text" format: these characters must be escaped, and hashtags written as templates.
const RESERVED = /[\\|{}@\[\]()<>#*_~]/g;
export function toCommentary(text) {
  const parts = text.split(/(#[\p{L}\p{N}_]+)/u);
  return parts.map((s) => (/^#[\p{L}\p{N}_]+$/u.test(s) ? `{hashtag|\\#|${s.slice(1)}}` : s.replace(RESERVED, (c) => '\\' + c))).join('');
}

const headers = (tok) => ({
  Authorization: `Bearer ${tok}`,
  'LinkedIn-Version': cfg.linkedin.version,
  'X-Restli-Protocol-Version': '2.0.0',
  'Content-Type': 'application/json',
});

export async function publish(post) {
  const tok = await token();
  if (!tok) throw new PublishError('LinkedIn is not connected', 'auth');
  const { res } = await call(`${cfg.linkedin.base}/rest/posts`, {
    method: 'POST',
    headers: headers(tok),
    body: JSON.stringify({
      author: `urn:li:organization:${cfg.linkedin.orgId}`,
      commentary: toCommentary(post.text),
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }),
  }, 'LinkedIn');
  const id = res.headers.get('x-restli-id') || res.headers.get('x-linkedin-id');
  return { id, url: id ? `https://www.linkedin.com/feed/update/${id}/` : null };
}

export async function check() {
  const tok = await token();
  if (!tok) throw new PublishError('LinkedIn is not connected', 'auth');
  const { body } = await call(`${cfg.linkedin.base}/rest/organizations/${encodeURIComponent(cfg.linkedin.orgId)}`, { headers: headers(tok) }, 'LinkedIn');
  return `connected to the page "${body?.localizedName || cfg.linkedin.orgId}"`;
}
