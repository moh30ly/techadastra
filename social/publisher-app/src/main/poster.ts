// Posts through a normal, visible Edge (or Chrome) window where YOU are logged in. Same steps as social/desktop.
// It never types passwords or solves captchas: when a site asks you to log in or verify, it stops for that site.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright-core'

export type Platform = 'x' | 'linkedin' | 'instagram'
export type DuePost = { id: string; platform: Platform; text: string; imageUrl?: string }
export type Result = { ok: boolean; url?: string | null; kind?: 'login' | 'failed' | 'unsure'; error?: string }
export const NAMES: Record<Platform, string> = { x: 'X', linkedin: 'LinkedIn', instagram: 'Instagram' }

export type PosterOptions = { profileDir: string; shotsDir: string; browser: 'msedge' | 'chrome'; linkedinPageAdminUrl: string }

class NeedsLogin extends Error {}
class Unsure extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pause = (a = 800, b = 2200) => sleep(a + Math.random() * (b - a))

export async function openBrowser(o: PosterOptions): Promise<BrowserContext> {
  // ADASTRA_BROWSER_PATH / ADASTRA_TEST_ROUTES are for developer tests only.
  const exe = process.env.ADASTRA_BROWSER_PATH
  const ctx = await chromium.launchPersistentContext(o.profileDir, {
    ...(exe ? { executablePath: exe } : { channel: o.browser }),
    headless: process.env.ADASTRA_HEADLESS === '1', viewport: null, args: ['--start-maximized'],
    chromiumSandbox: true, // keep Edge's normal sandbox (no --no-sandbox warning bar)
  })
  if (process.env.ADASTRA_TEST_ROUTES) await (await import(/* @vite-ignore */ process.env.ADASTRA_TEST_ROUTES)).default(ctx)
  return ctx
}

async function shot(o: PosterOptions, page: Page, name: string) {
  fs.mkdirSync(o.shotsDir, { recursive: true })
  await page.screenshot({ path: path.join(o.shotsDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}.png`) }).catch(() => {})
}
function checkWall(page: Page, platform: Platform) {
  const u = page.url()
  if (/\/(login|signin|uas\/login|checkpoint|challenge|authwall|captcha|account\/access|i\/flow\/login)/i.test(u)) {
    throw new NeedsLogin(`${NAMES[platform]} is asking you to log in or verify.`)
  }
}
async function first(locators: Locator[], timeout = 15000): Promise<Locator | null> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    for (const l of locators) if (await l.first().isVisible().catch(() => false)) return l.first()
    await sleep(400)
  }
  return null
}

async function postX(o: PosterOptions, page: Page, post: DuePost, dry: boolean) {
  await page.goto(`https://x.com/intent/post?text=${encodeURIComponent(post.text)}`, { waitUntil: 'domcontentloaded' })
  await pause(2500, 4000)
  checkWall(page, 'x')
  const btn = await first([page.locator('[data-testid="tweetButton"]'), page.locator('[data-testid="tweetButtonInline"]')])
  if (!btn) {
    await shot(o, page, 'x-no-button')
    if (await page.locator('input[autocomplete="username"]').count()) throw new NeedsLogin('X is not logged in.')
    throw new Error('X: could not find the Post button.')
  }
  await shot(o, page, 'x-ready')
  if (dry) return null
  await pause()
  await btn.click()
  const link = await first([page.locator('[data-testid="toast"] a[href*="/status/"]')], 20000)
  if (link) return new URL((await link.getAttribute('href')) || '', 'https://x.com').toString()
  await shot(o, page, 'x-after')
  if (await page.locator('[data-testid="tweetButton"]').isVisible().catch(() => false)) throw new Unsure('X: the Post button is still there after pressing it.')
  return null
}

/** Any company page address → its admin dashboard, where page admins can post as the page. */
export function linkedinAdminUrl(input: string) {
  const m = String(input || '').match(/linkedin\.com\/company\/([^/?#]+)/i)
  if (!m) return input
  return /\/admin(\/|$)/i.test(input) ? input : `https://www.linkedin.com/company/${m[1]}/admin/dashboard/`
}

const START = /start a post|create a post|write a post|^create post$/i

async function postLinkedIn(o: PosterOptions, page: Page, post: DuePost, dry: boolean) {
  await page.goto(linkedinAdminUrl(o.linkedinPageAdminUrl), { waitUntil: 'domcontentloaded' })
  await pause(4000, 6000)
  checkWall(page, 'linkedin')
  const bodyText = await page.locator('body').innerText().catch(() => '')
  if (/linkedin page isn.t available|page you.re searching for no longer exists/i.test(bodyText)) {
    await shot(o, page, 'li-unavailable')
    throw new Error("LinkedIn: that address doesn't open the admin view. In Settings, paste the address of your page's admin dashboard (the one with the page's number, like https://www.linkedin.com/company/147060744/admin/dashboard/).")
  }
  if (!/\/admin(\/|$)/i.test(new URL(page.url()).pathname)) {
    await shot(o, page, 'li-not-admin')
    throw new Error('LinkedIn: the logged-in profile is not an admin of the company page (LinkedIn did not open the admin view). Log in with a page admin profile.')
  }
  const startLocators = () => [
    page.getByRole('button', { name: START }), page.getByRole('link', { name: START }),
    page.getByRole('menuitem', { name: START }), page.getByText(START),
  ]
  let start = await first(startLocators(), 10000)
  if (!start) {
    // Newer admin layout: a "Create" button that opens a menu with "Start a post".
    const create = await first([page.getByRole('button', { name: /^\s*create\s*$/i }), page.locator('button:has-text("Create")')], 5000)
    if (create) { await create.click(); await pause(); start = await first(startLocators(), 6000) }
  }
  if (!start) {
    await shot(o, page, 'li-no-start')
    const seen = await page.locator('button:visible, a[role="button"]:visible').evaluateAll((els) =>
      [...new Set(els.map((e) => (e.textContent || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()).filter((t) => t && t.length < 40))].slice(0, 25))
      .catch(() => [] as string[])
    throw new Error(`LinkedIn: could not find "Start a post" on ${new URL(page.url()).pathname}. Buttons on the page: ${seen.join(' | ') || 'none'}`)
  }
  await start.click()
  await pause(1500, 2500)
  const editor = await first([page.locator('div.ql-editor[contenteditable="true"]'), page.locator('div[role="textbox"][contenteditable="true"]')])
  if (!editor) { await shot(o, page, 'li-no-editor'); throw new Error('LinkedIn: the post editor did not open.') }
  await editor.click()
  await page.keyboard.insertText(post.text)
  await pause()
  await page.keyboard.press('Escape').catch(() => {}) // closes a hashtag suggestion list
  await pause(500, 900)
  const keep = page.getByRole('button', { name: /continue editing|go back/i })
  if (await keep.first().isVisible().catch(() => false)) await keep.first().click()
  const postBtn = await first([page.locator('button.share-actions__primary-action'), page.getByRole('button', { name: /^post$/i })])
  if (!postBtn) { await shot(o, page, 'li-no-post'); throw new Error('LinkedIn: could not find the Post button.') }
  await shot(o, page, 'li-ready')
  if (dry) return null
  await pause()
  await postBtn.click()
  // Wait until LinkedIn has really sent it: the editor closes and the "Post successful" notice shows.
  // Leaving earlier makes LinkedIn ask to save the post as a draft.
  const box = editor
  const draftAsk = page.getByText(/save (this post )?as (a )?draft|discard (this )?post/i).first()
  const end = Date.now() + 90000
  while (Date.now() < end) {
    if (await draftAsk.isVisible().catch(() => false)) { await shot(o, page, 'li-draft-ask'); throw new Unsure('LinkedIn asked to save the post as a draft, so it may not have been sent. Check the page.') }
    const open = (await box.isVisible().catch(() => false)) || (await postBtn.isVisible().catch(() => false))
    if (!open) break
    await sleep(1000)
  }
  if ((await box.isVisible().catch(() => false)) || (await postBtn.isVisible().catch(() => false))) { await shot(o, page, 'li-after'); throw new Unsure('LinkedIn: the post editor is still open 90 seconds after pressing Post.') }
  await first([page.getByText(/post successful|your post (was|has been) (posted|shared)|view post/i)], 20000)
  await pause(8000, 12000) // let LinkedIn finish before the tab closes
  const view = page.locator('a[href*="/feed/update/"]').first()
  const href = (await view.isVisible().catch(() => false)) ? await view.getAttribute('href') : null
  return href ? new URL(href, 'https://www.linkedin.com').toString() : null
}

async function postInstagram(o: PosterOptions, page: Page, post: DuePost, dry: boolean) {
  if (!post.imageUrl) throw new Error('Instagram: this post has no image.')
  const img = path.join(os.tmpdir(), `adastra-${post.id}.jpg`)
  const r = await fetch(post.imageUrl, { signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error(`Instagram: could not download the image (${r.status}).`)
  fs.writeFileSync(img, Buffer.from(await r.arrayBuffer()))
  try {
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' })
    await pause(3000, 5000)
    checkWall(page, 'instagram')
    if (await page.locator('input[name="username"]').isVisible().catch(() => false)) throw new NeedsLogin('Instagram is not logged in.')
    const notNow = page.getByRole('button', { name: /^not now$/i })
    if (await notNow.first().isVisible().catch(() => false)) { await notNow.first().click(); await pause() }
    // Newer layout: "Create new → Post" in the sidebar (icons only on a narrow window); older: "Create" / "New post".
    const create = await first([
      page.getByRole('link', { name: /^post$/i }), page.locator('svg[aria-label="Post"]'),
      page.locator('svg[aria-label="New post"]'), page.getByRole('link', { name: /^(create|new post)$/i }),
    ])
    if (!create) {
      await shot(o, page, 'ig-no-create')
      const seen = await page.locator('a:visible, [role="button"]:visible, svg[aria-label]:visible').evaluateAll((els) =>
        [...new Set(els.map((e) => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim()).filter((t) => t && t.length < 30))].slice(0, 25))
        .catch(() => [] as string[])
      throw new Error(`Instagram: could not find the Post button. Seen: ${seen.join(' | ') || 'nothing'}`)
    }
    await create.click()
    await pause(1500, 2500)
    if (!(await page.locator('input[type="file"]').count())) {
      // The old "Create" opens a small menu: Post / AI / Live.
      const sub = await first([page.getByRole('link', { name: /^post$/i }), page.getByRole('menuitem', { name: /^post$/i }), page.getByText(/^post$/i)], 4000)
      if (sub) { await sub.click(); await pause() }
    }
    const input = page.locator('input[type="file"]').first()
    await input.waitFor({ state: 'attached', timeout: 15000 })
    await input.setInputFiles(img)
    await pause(2500, 4000)
    // Crop → Edit → (sometimes more) → caption. Press Next until the caption box shows up.
    const captionLocators = () => [
      page.locator('[aria-label^="Write a caption"][contenteditable="true"]'), page.locator('[aria-placeholder^="Write a caption"]'),
      page.locator('textarea[aria-label^="Write a caption"]'), page.locator('[role="dialog"] [contenteditable="true"][role="textbox"]'),
      page.locator('[role="dialog"] [contenteditable="true"]'), page.locator('[role="dialog"] textarea'),
    ]
    let caption: Locator | null = null
    for (let i = 0; i < 4 && !caption; i++) {
      caption = await first(captionLocators(), 1500)
      if (caption) break
      const next = await first([page.getByRole('button', { name: /^next$/i }), page.locator('[role="dialog"]').getByText(/^next$/i)], 8000)
      if (!next) break
      await next.click()
      await pause(2000, 3000)
    }
    caption ||= await first(captionLocators(), 6000)
    if (!caption) {
      await shot(o, page, 'ig-no-caption')
      const seen = await page.locator('[role="dialog"] [aria-label]:visible, [role="dialog"] [role="button"]:visible, [role="dialog"] h1:visible, [role="dialog"] h2:visible').evaluateAll((els) =>
        [...new Set(els.map((e) => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim()).filter((t) => t && t.length < 40))].slice(0, 25))
        .catch(() => [] as string[])
      throw new Error(`Instagram: could not find the caption box. Seen in the post window: ${seen.join(' | ') || 'nothing'}`)
    }
    await caption.click()
    await page.keyboard.insertText(post.text)
    await pause()
    const share = await first([page.getByRole('button', { name: /^share$/i }), page.locator('[role="dialog"]').getByText(/^share$/i)])
    if (!share) { await shot(o, page, 'ig-no-share'); throw new Error('Instagram: could not find Share.') }
    await shot(o, page, 'ig-ready')
    if (dry) return null
    await pause()
    await share.click()
    const done = await first([page.getByText(/your post has been shared|post shared|reel shared/i)], 120000)
    if (!done) { await shot(o, page, 'ig-after'); throw new Unsure('Instagram: did not see "Your post has been shared".') }
    return null
  } finally {
    fs.rmSync(img, { force: true })
  }
}

const FLOWS = { x: postX, linkedin: postLinkedIn, instagram: postInstagram }

/** Posts one post in a new tab of ctx. dry = go through everything but don't press the final button. */
export async function postOne(o: PosterOptions, ctx: BrowserContext, post: DuePost, dry = false): Promise<Result> {
  // Use the empty tab the browser opens with, so there is no stray about:blank tab.
  const page = ctx.pages().find((p) => p.url() === 'about:blank') || (await ctx.newPage())
  try {
    const url = await FLOWS[post.platform](o, page, post, dry)
    return { ok: true, url }
  } catch (e: any) {
    await shot(o, page, `${post.platform}-error`)
    if (e instanceof NeedsLogin) return { ok: false, kind: 'login', error: e.message }
    return { ok: false, kind: e instanceof Unsure ? 'unsure' : 'failed', error: String(e?.message || e).split('\n')[0] }
  } finally {
    await pause(2000, 3000)
    if (ctx.pages().length > 1) await page.close().catch(() => {})
    else await page.goto('about:blank').catch(() => {})
  }
}

export const LOGIN_URLS = ['https://x.com/login', 'https://www.linkedin.com/login', 'https://www.instagram.com/accounts/login/']
