// Adastra desktop poster: posts the approved posts through a normal, visible Edge window where YOU are logged in.
//   node poster.mjs login            open the sites so you can log in (once; the login is kept in ./profile)
//   node poster.mjs test [platform]  go through a post without pressing the final Post button (screenshots in ./shots)
//   node poster.mjs run              keep running: every few minutes, post whatever is due
// It never types passwords, never solves captchas, and stops for a platform whenever the site asks you to log in or verify.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '1.0.0';
const cfgFile = path.join(here, 'config.json');
if (!fs.existsSync(cfgFile)) { console.error('config.json is missing. Copy config.example.json to config.json and fill it in.'); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
const PROFILE = path.join(here, 'profile');
const SHOTS = path.join(here, 'shots');
const NAMES = { x: 'X', linkedin: 'LinkedIn', instagram: 'Instagram' };
const status = {}; // per platform: { state: 'ok' | 'needs-login' | 'error', message }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (a = 800, b = 2200) => sleep(a + Math.random() * (b - a)); // unhurried, like a person
const stamp = () => new Date().toLocaleString();
const say = (...a) => console.log(`[${stamp()}]`, ...a);

class NeedsLogin extends Error {}
class Unsure extends Error {} // we pressed Post but couldn't confirm it went out

// ── server ───────────────────────────────────────────────────────────────────
async function server(p, body = {}) {
  const res = await fetch(`${cfg.server.replace(/\/+$/, '')}/social/agent/${p}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`server said ${res.status}: ${j.error || ''}`);
  return j;
}

// ── browser ──────────────────────────────────────────────────────────────────
async function openBrowser() {
  const opts = { headless: false, viewport: null, args: ['--start-maximized'] };
  // "browser": "msedge" (default, built into Windows) or "chrome"; "executablePath" for any other Chromium.
  if (cfg.executablePath) opts.executablePath = cfg.executablePath; else opts.channel = cfg.browser || 'msedge';
  if (process.env.POSTER_HEADLESS === '1') opts.headless = true;
  const ctx = await chromium.launchPersistentContext(PROFILE, opts);
  if (process.env.POSTER_TEST_ROUTES) await (await import(process.env.POSTER_TEST_ROUTES)).default(ctx); // developer tests only
  return ctx;
}
async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}.png`) }).catch(() => {});
}
function checkWall(page, platform) {
  const u = page.url();
  if (/\/(login|signin|uas\/login|checkpoint|challenge|authwall|captcha|account\/access|i\/flow\/login)/i.test(u)) throw new NeedsLogin(`${NAMES[platform]} is asking you to log in or verify (${new URL(u).pathname}).`);
}
const first = async (page, locators, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const l of locators) { if (await l.first().isVisible().catch(() => false)) return l.first(); }
    await sleep(400);
  }
  return null;
};

// ── X ────────────────────────────────────────────────────────────────────────
async function postX(page, post, { dry }) {
  await page.goto(`https://x.com/intent/post?text=${encodeURIComponent(post.text)}`, { waitUntil: 'domcontentloaded' });
  await pause(2500, 4000);
  checkWall(page, 'x');
  const btn = await first(page, [page.locator('[data-testid="tweetButton"]'), page.locator('[data-testid="tweetButtonInline"]')]);
  if (!btn) { await shot(page, 'x-no-button'); if (await page.locator('input[autocomplete="username"]').count()) throw new NeedsLogin('X is not logged in.'); throw new Error('X: could not find the Post button (screenshot in shots).'); }
  await shot(page, 'x-ready');
  if (dry) return { url: null };
  await pause();
  await btn.click();
  // X shows a "Your post was sent" toast with a View link.
  const link = await first(page, [page.locator('[data-testid="toast"] a[href*="/status/"]')], 20000);
  if (link) return { url: new URL(await link.getAttribute('href'), 'https://x.com').toString() };
  await shot(page, 'x-after');
  if (await page.locator('[data-testid="tweetButton"]').isVisible().catch(() => false)) throw new Unsure('X: the Post button is still there after pressing it (screenshot in shots).');
  return { url: null };
}

// ── LinkedIn (company page) ──────────────────────────────────────────────────
async function postLinkedIn(page, post, { dry }) {
  await page.goto(cfg.linkedinPageAdminUrl, { waitUntil: 'domcontentloaded' });
  await pause(3000, 5000);
  checkWall(page, 'linkedin');
  let start = await first(page, [page.getByRole('button', { name: /start a post/i })], 8000);
  if (!start) {
    const create = await first(page, [page.getByRole('button', { name: /^create$/i })], 5000);
    if (create) { await create.click(); await pause(); start = await first(page, [page.getByText(/start a post/i)], 5000); }
  }
  if (!start) { await shot(page, 'li-no-start'); throw new Error('LinkedIn: could not find "Start a post" on the page admin view. Check linkedinPageAdminUrl in config.json (screenshot in shots).'); }
  await start.click();
  await pause(1500, 2500);
  const editor = await first(page, [page.locator('div.ql-editor[contenteditable="true"]'), page.locator('div[role="textbox"][contenteditable="true"]')]);
  if (!editor) { await shot(page, 'li-no-editor'); throw new Error('LinkedIn: the post editor did not open (screenshot in shots).'); }
  await editor.click();
  await page.keyboard.insertText(post.text);
  await pause();
  await page.keyboard.press('Escape').catch(() => {}); // closes a hashtag suggestion list, if one opened
  await pause(500, 900);
  // Escape can ask "discard post?"; if so, keep editing.
  const keep = page.getByRole('button', { name: /continue editing|go back/i });
  if (await keep.first().isVisible().catch(() => false)) await keep.first().click();
  const postBtn = await first(page, [page.locator('button.share-actions__primary-action'), page.getByRole('button', { name: /^post$/i })]);
  if (!postBtn) { await shot(page, 'li-no-post'); throw new Error('LinkedIn: could not find the Post button (screenshot in shots).'); }
  await shot(page, 'li-ready');
  if (dry) return { url: null };
  await pause();
  await postBtn.click();
  const done = await first(page, [page.getByText(/post successful|your post (was|has been) (posted|shared)|view post/i)], 30000);
  if (!done && (await postBtn.isVisible().catch(() => false))) { await shot(page, 'li-after'); throw new Unsure('LinkedIn: the Post button is still there after pressing it (screenshot in shots).'); }
  const view = page.locator('a[href*="/feed/update/"]').first();
  const href = (await view.isVisible().catch(() => false)) ? await view.getAttribute('href') : null;
  return { url: href ? new URL(href, 'https://www.linkedin.com').toString() : null };
}

// ── Instagram ────────────────────────────────────────────────────────────────
async function postInstagram(page, post, { dry }) {
  const img = path.join(os.tmpdir(), `adastra-${post.id}.jpg`);
  const r = await fetch(post.imageUrl, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Instagram: could not download the image (${r.status})`);
  fs.writeFileSync(img, Buffer.from(await r.arrayBuffer()));

  await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' });
  await pause(3000, 5000);
  checkWall(page, 'instagram');
  if (await page.locator('input[name="username"]').isVisible().catch(() => false)) throw new NeedsLogin('Instagram is not logged in.');
  // Dismiss "Turn on notifications?" and similar.
  const notNow = page.getByRole('button', { name: /^not now$/i });
  if (await notNow.first().isVisible().catch(() => false)) { await notNow.first().click(); await pause(); }

  const create = await first(page, [page.locator('svg[aria-label="New post"]'), page.getByRole('link', { name: /^(create|new post)$/i })]);
  if (!create) { await shot(page, 'ig-no-create'); throw new Error('Instagram: could not find the Create button (screenshot in shots).'); }
  await create.click();
  await pause();
  const sub = page.locator('svg[aria-label="Post"]').first(); // newer layout: Create → Post
  if (await sub.isVisible().catch(() => false)) { await sub.click(); await pause(); }
  const input = page.locator('input[type="file"]').first();
  await input.waitFor({ state: 'attached', timeout: 15000 });
  await input.setInputFiles(img);
  await pause(2500, 4000);
  for (let i = 0; i < 2; i++) { // crop → filters → caption
    const next = await first(page, [page.getByRole('button', { name: /^next$/i })]);
    if (!next) { await shot(page, `ig-no-next-${i}`); throw new Error('Instagram: could not find Next (screenshot in shots).'); }
    await next.click();
    await pause(1500, 2500);
  }
  const caption = await first(page, [page.locator('div[aria-label^="Write a caption"][contenteditable="true"]'), page.locator('textarea[aria-label^="Write a caption"]')]);
  if (!caption) { await shot(page, 'ig-no-caption'); throw new Error('Instagram: could not find the caption box (screenshot in shots).'); }
  await caption.click();
  await page.keyboard.insertText(post.text);
  await pause();
  const share = await first(page, [page.getByRole('button', { name: /^share$/i })]);
  if (!share) { await shot(page, 'ig-no-share'); throw new Error('Instagram: could not find Share (screenshot in shots).'); }
  await shot(page, 'ig-ready');
  if (dry) return { url: null };
  await pause();
  await share.click();
  const done = await first(page, [page.getByText(/your post has been shared|post shared|reel shared/i)], 120000);
  if (!done) { await shot(page, 'ig-after'); throw new Unsure('Instagram: did not see "Your post has been shared" (screenshot in shots).'); }
  fs.rmSync(img, { force: true });
  return { url: null };
}

const FLOWS = { x: postX, linkedin: postLinkedIn, instagram: postInstagram };

// ── commands ─────────────────────────────────────────────────────────────────
async function login() {
  const ctx = await openBrowser();
  const urls = ['https://x.com/login', 'https://www.linkedin.com/login', 'https://www.instagram.com/accounts/login/'];
  const pages = ctx.pages();
  for (let i = 0; i < urls.length; i++) { const p = pages[i] || (await ctx.newPage()); await p.goto(urls[i]).catch(() => {}); }
  console.log('\nLog in to X, LinkedIn and Instagram in the Edge window (as the Adastra accounts).');
  console.log('For LinkedIn, use a profile that is an admin of the company page.');
  console.log('When you are done, close the Edge window. The logins are kept for next time.\n');
  await new Promise((r) => ctx.on('close', r));
}

async function postOne(ctx, post, { dry = false } = {}) {
  const page = await ctx.newPage();
  try {
    const r = await FLOWS[post.platform](page, post, { dry });
    status[post.platform] = { state: 'ok', message: '' };
    return { ok: true, url: r.url };
  } catch (e) {
    await shot(page, `${post.platform}-error`);
    if (e instanceof NeedsLogin) { status[post.platform] = { state: 'needs-login', message: e.message }; return { ok: false, kind: 'login', error: e.message }; }
    status[post.platform] = { state: 'error', message: e.message };
    return { ok: false, kind: e instanceof Unsure ? 'unsure' : 'failed', error: e.message };
  } finally {
    await pause(2000, 3000);
    await page.close().catch(() => {});
  }
}

async function test(platform) {
  const sample = {
    x: { id: 'test', platform: 'x', text: 'Test from the Adastra desktop poster (not posted).' },
    linkedin: { id: 'test', platform: 'linkedin', text: 'Test from the Adastra desktop poster (not posted). #test' },
    instagram: { id: 'test', platform: 'instagram', text: 'Test from the Adastra desktop poster (not posted).', imageUrl: `${cfg.server.replace(/\/+$/, '')}/assets/img/og.png` },
  };
  const ctx = await openBrowser();
  for (const p of platform ? [platform] : Object.keys(FLOWS)) {
    say(`testing ${NAMES[p]} (stops before the final Post button)…`);
    const r = await postOne(ctx, sample[p], { dry: true });
    say(r.ok ? `${NAMES[p]}: OK, everything was found.` : `${NAMES[p]}: ${r.error}`);
  }
  await ctx.close();
  console.log(`\nScreenshots are in ${SHOTS}`);
}

async function run() {
  say(`Adastra desktop poster ${VERSION}. Leave this window open; close it to stop.`);
  let wait = 300;
  for (;;) {
    try {
      const { posts, pollSeconds } = await server('poll', { version: VERSION, status });
      wait = pollSeconds || 300;
      if (posts.length) {
        const ctx = await openBrowser();
        try {
          for (const post of posts) {
            const { ok } = await server(`posts/${post.id}/claim`);
            if (!ok) continue;
            say(`posting to ${NAMES[post.platform]}: ${post.text.slice(0, 60).replace(/\n/g, ' ')}…`);
            const r = await postOne(ctx, post);
            await server(`posts/${post.id}/result`, r);
            say(r.ok ? `${NAMES[post.platform]}: posted ${r.url || ''}` : `${NAMES[post.platform]}: ${r.error}`);
            if (r.kind === 'login') say(`>>> Log in to ${NAMES[post.platform]} again: close this window, run login.bat, then start.bat.`);
            await pause(20000, 40000); // a gap between networks
          }
        } finally { await ctx.close().catch(() => {}); }
        await server('poll', { version: VERSION, status }).catch(() => {}); // report the latest login status
      }
    } catch (e) {
      say(`could not reach the server: ${e.message}`);
      wait = 120;
    }
    await sleep(wait * 1000);
  }
}

const [cmd = 'run', arg] = process.argv.slice(2);
if (cmd === 'login') await login();
else if (cmd === 'test') await test(arg);
else if (cmd === 'run') await run();
else console.log('Use: login | test [x|linkedin|instagram] | run');
