// Everything the service reads from the environment (.env on the server) and from social/settings.json.
import fs from 'node:fs';
import path from 'node:path';

const env = (k, d = '') => (process.env[k] ?? d).trim();

export const SOCIAL_DIR = env('SOCIAL_DIR', '/social'); // settings.json, brand.md, queue/
export const MEDIA_DIR = env('MEDIA_DIR', '/media'); // generated Instagram images, served at /social-media/

export function loadSettings() {
  return JSON.parse(fs.readFileSync(path.join(SOCIAL_DIR, 'settings.json'), 'utf8'));
}
export function loadBrand() {
  try { return fs.readFileSync(path.join(SOCIAL_DIR, 'brand.md'), 'utf8'); } catch { return ''; }
}

export const cfg = {
  port: Number(env('PORT', '3100')),
  databaseUrl: env('DATABASE_URL'),
  publicUrl: env('PUBLIC_URL', 'https://www.techadastra.com').replace(/\/+$/, ''),
  adminPassword: env('SOCIAL_ADMIN_PASSWORD'),
  sessionSecret: env('SOCIAL_SESSION_SECRET') || env('SOCIAL_ADMIN_PASSWORD'),
  // Nothing is really posted until this is set to 0.
  dryRun: env('SOCIAL_DRY_RUN', '1') !== '0',
  anthropicKey: env('ANTHROPIC_API_KEY'),
  // Shared secret for the desktop helper on your PC (social/desktop). Long and random.
  agentToken: env('SOCIAL_AGENT_TOKEN'),

  x: {
    // OAuth 2.0 (apps made since Dec 2026): Client ID and Secret, then the Connect X button.
    clientId: env('X_CLIENT_ID'),
    clientSecret: env('X_CLIENT_SECRET'),
    // OAuth 1.0a (older apps only): used when X_CLIENT_ID is not set.
    apiKey: env('X_API_KEY'),
    apiSecret: env('X_API_SECRET'),
    accessToken: env('X_ACCESS_TOKEN'),
    accessSecret: env('X_ACCESS_SECRET'),
    handle: env('X_HANDLE', 'techadastra'),
    base: env('X_API_BASE', 'https://api.x.com'),
    authBase: env('X_AUTH_BASE', 'https://x.com'),
  },
  linkedin: {
    clientId: env('LINKEDIN_CLIENT_ID'),
    clientSecret: env('LINKEDIN_CLIENT_SECRET'),
    orgId: env('LINKEDIN_ORG_ID'),
    accessToken: env('LINKEDIN_ACCESS_TOKEN'), // optional: a token pasted from the developer portal
    version: env('LINKEDIN_VERSION', '202611'), // LinkedIn API version (YYYYMM); each one works for about a year
    base: env('LINKEDIN_API_BASE', 'https://api.linkedin.com'),
    authBase: env('LINKEDIN_AUTH_BASE', 'https://www.linkedin.com'),
  },
  instagram: {
    userId: env('IG_USER_ID'),
    accessToken: env('IG_ACCESS_TOKEN'),
    // graph.instagram.com = "Instagram API with Instagram Login" (no Facebook Page needed).
    // Use https://graph.facebook.com for the Facebook Login variant.
    base: env('IG_API_BASE', 'https://graph.instagram.com'),
    version: env('IG_API_VERSION', 'v23.0'),
  },
};

export const PLATFORMS = ['linkedin', 'x', 'instagram'];
export const PLATFORM_NAMES = { linkedin: 'LinkedIn', x: 'X', instagram: 'Instagram' };
