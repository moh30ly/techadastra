import { app, BrowserWindow, ipcMain, safeStorage, shell, Tray, Menu, nativeImage } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import type { BrowserContext } from 'playwright-core'
import { openBrowser, postOne, LOGIN_URLS, NAMES, type DuePost, type Platform, type PosterOptions } from './poster'
import iconPath from '../../build/icon.png?asset'

import pkg from '../../package.json'
const VERSION: string = pkg.version
const PLATFORMS: Platform[] = ['x', 'linkedin', 'instagram']

// ---- settings + token (token stored encrypted on this PC) ----
type Settings = { server: string; linkedinPageAdminUrl: string; browser: 'msedge' | 'chrome'; autoPost: boolean; startWithWindows: boolean }
const DEFAULTS: Settings = {
  server: 'https://www.techadastra.com',
  linkedinPageAdminUrl: 'https://www.linkedin.com/company/147060744/admin/dashboard/',
  browser: 'msedge', autoPost: true, startWithWindows: false,
}
const file = (n: string) => join(app.getPath('userData'), n)
function loadSettings(): Settings {
  try {
    const s = { ...DEFAULTS, ...JSON.parse(readFileSync(file('settings.json'), 'utf8')) }
    if (/linkedin\.com\/company\/adastra-tech-and-consultancy/i.test(s.linkedinPageAdminUrl)) s.linkedinPageAdminUrl = DEFAULTS.linkedinPageAdminUrl
    return s
  } catch { return { ...DEFAULTS } }
}
function saveSettings(s: Settings) { writeFileSync(file('settings.json'), JSON.stringify(s, null, 2)) }
function saveToken(t: string) {
  writeFileSync(file('token.bin'), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t, 'utf8'))
}
function loadToken(): string {
  try {
    if (!existsSync(file('token.bin'))) return ''
    const b = readFileSync(file('token.bin'))
    return b.length ? (safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8')) : ''
  } catch { return '' }
}

let settings: Settings
let token = ''

// ---- server API ----
async function api(path: string, body: any = {}, base = settings.server, tok = token) {
  if (!tok) throw new Error('Not signed in')
  const res = await fetch(base.replace(/\/+$/, '') + '/social/agent/' + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data: any = await res.json().catch(() => ({}))
  if (res.status === 401) throw new Error('The server did not accept the access key. Check SOCIAL_AGENT_TOKEN.')
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data
}

// ---- activity log + status, pushed to the window ----
type LogLine = { at: number; level: 'info' | 'warn' | 'error'; text: string }
const log: LogLine[] = []
const status: Record<string, { state: string; message: string; at: number }> = {}
let busy = ''
let lastPoll = 0
let lastError = ''
function emit() { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('engine', engineState()) }
function say(level: LogLine['level'], text: string) { log.unshift({ at: Date.now(), level, text }); log.length = Math.min(log.length, 300); emit() }
const engineState = () => ({ autoPost: settings.autoPost, busy, lastPoll, lastError, status, log: log.slice(0, 200), version: VERSION })

// ---- posting engine ----
const posterOpts = (): PosterOptions => ({ profileDir: file('browser-profile'), shotsDir: file('screenshots'), browser: settings.browser, linkedinPageAdminUrl: settings.linkedinPageAdminUrl })
let browserOpen: BrowserContext | null = null // the login window, while open
const reportStatus = () => Object.fromEntries(Object.entries(status).map(([k, v]) => [k, { state: v.state, message: v.message }]))

let timer: ReturnType<typeof setTimeout> | null = null
function schedule(sec: number) { if (timer) clearTimeout(timer); timer = setTimeout(() => void cycle(), sec * 1000) }

async function cycle(force = false) {
  if (!token) return schedule(60)
  if (busy) return schedule(60)
  if (!settings.autoPost && !force) { schedule(60); return }
  let wait = 300
  try {
    busy = 'Checking for due posts…'; emit()
    const { posts, pollSeconds } = (await api('poll', { version: `app ${VERSION}`, status: reportStatus() })) as { posts: DuePost[]; pollSeconds: number }
    lastPoll = Date.now(); lastError = ''
    wait = pollSeconds || 300
    if (posts.length && browserOpen) { say('warn', 'Posts are due, but the login window is open. Close it and they will go out.'); wait = 60 }
    else if (posts.length) {
      const ctx = await openBrowser(posterOpts())
      try {
        for (const post of posts) {
          const { ok } = await api(`posts/${post.id}/claim`)
          if (!ok) continue
          busy = `Posting to ${NAMES[post.platform]}…`; emit()
          say('info', `Posting to ${NAMES[post.platform]}: ${post.text.slice(0, 70).replace(/\n/g, ' ')}…`)
          const r = await postOne(posterOpts(), ctx, post)
          status[post.platform] = { state: r.ok ? 'ok' : r.kind === 'login' ? 'needs-login' : 'error', message: r.error || '', at: Date.now() }
          await api(`posts/${post.id}/result`, r)
          say(r.ok ? 'info' : 'error', r.ok ? `${NAMES[post.platform]}: posted ${r.url || ''}` : `${NAMES[post.platform]}: ${r.error}`)
          await new Promise((res) => setTimeout(res, 20000 + Math.random() * 20000))
        }
      } finally { await ctx.close().catch(() => {}) }
      await api('poll', { version: `app ${VERSION}`, status: reportStatus() }).catch(() => {})
    }
  } catch (e: any) {
    lastError = String(e?.message || e)
    say('error', `Could not reach the server: ${lastError}`)
    wait = 120
  } finally {
    busy = ''; emit()
    schedule(wait)
  }
}

// ---- IPC ----
ipcMain.handle('session:get', async () => ({ loggedIn: !!token, server: settings.server }))
ipcMain.handle('auth:login', async (_e, { server, token: t }: { server: string; token: string }) => {
  const base = (server || DEFAULTS.server).trim().replace(/\/+$/, '')
  const today = new Date().toISOString().slice(0, 10)
  await api('posts/list', { from: today, to: today }, base, t.trim())
  token = t.trim(); saveToken(token)
  settings = { ...settings, server: base }; saveSettings(settings)
  say('info', 'Signed in.')
  schedule(3)
  return { server: base }
})
ipcMain.handle('auth:logout', async () => { token = ''; saveToken(''); if (timer) clearTimeout(timer); return true })

ipcMain.handle('posts:list', async (_e, range) => api('posts/list', range))
ipcMain.handle('posts:create', async (_e, p) => { const r = await api('posts/create', p); if (p.now) schedule(3); return r })
ipcMain.handle('posts:update', async (_e, { id, ...b }) => { const r = await api(`posts/${id}/update`, b); if (b.now) schedule(3); return r })
ipcMain.handle('card:preview', async (_e, card) => (await api('card-preview', { card })).dataUrl as string)

ipcMain.handle('engine:get', async () => engineState())
ipcMain.handle('engine:setAuto', async (_e, on: boolean) => { settings = { ...settings, autoPost: !!on }; saveSettings(settings); say('info', on ? 'Automatic posting is on.' : 'Automatic posting is paused.'); if (on) schedule(3); return engineState() })
ipcMain.handle('engine:checkNow', async () => { void cycle(true); return true })
ipcMain.handle('engine:openLogin', async () => {
  if (browserOpen) return true
  if (busy) throw new Error('The app is posting right now. Try again in a minute.')
  browserOpen = await openBrowser(posterOpts())
  const pages = browserOpen.pages()
  for (let i = 0; i < LOGIN_URLS.length; i++) { const p = pages[i] || (await browserOpen.newPage()); await p.goto(LOGIN_URLS[i]).catch(() => {}) }
  say('info', 'Login window opened. Log in to each site, then close the window.')
  browserOpen.on('close', () => {
    browserOpen = null
    for (const p of PLATFORMS) if (status[p]?.state === 'needs-login') delete status[p]
    say('info', 'Login window closed. Logins are kept for next time.')
    schedule(3)
  })
  return true
})
ipcMain.handle('engine:test', async (_e, platform: Platform) => {
  if (busy || browserOpen) throw new Error('Close the login window and wait for posting to finish first.')
  busy = `Testing ${NAMES[platform]}…`; emit()
  const samples: Record<Platform, DuePost> = {
    x: { id: 'test', platform: 'x', text: 'Test from Adastra Social Publisher (not posted).' },
    linkedin: { id: 'test', platform: 'linkedin', text: 'Test from Adastra Social Publisher (not posted).' },
    instagram: { id: 'test', platform: 'instagram', text: 'Test from Adastra Social Publisher (not posted).', imageUrl: settings.server.replace(/\/+$/, '') + '/assets/img/og.png' },
  }
  const ctx = await openBrowser(posterOpts())
  try {
    const r = await postOne(posterOpts(), ctx, samples[platform], true)
    status[platform] = { state: r.ok ? 'ok' : r.kind === 'login' ? 'needs-login' : 'error', message: r.error || '', at: Date.now() }
    say(r.ok ? 'info' : 'error', r.ok ? `Test ${NAMES[platform]}: everything was found (nothing was posted).` : `Test ${NAMES[platform]}: ${r.error}`)
    return r
  } finally { await ctx.close().catch(() => {}); busy = ''; emit() }
})
ipcMain.handle('engine:openScreenshots', async () => { await shell.openPath(file('screenshots')); return true })

ipcMain.handle('settings:get', async () => settings)
ipcMain.handle('settings:set', async (_e, patch: Partial<Settings>) => {
  settings = { ...settings, ...patch }
  if (!['msedge', 'chrome'].includes(settings.browser)) settings.browser = 'msedge'
  saveSettings(settings)
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.startWithWindows, args: ['--hidden'] })
  return settings
})
ipcMain.handle('open:external', async (_e, url: string) => { if (/^https:\/\//i.test(url)) await shell.openExternal(url); return true })

// ---- window + tray (closing the window keeps posting in the background) ----
let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
function createWindow(show = true) {
  win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 900, minHeight: 640, show,
    title: 'Adastra Social Publisher', icon: iconPath, backgroundColor: '#0a1322',
    webPreferences: { preload: join(__dirname, '../preload/index.mjs'), sandbox: false },
  })
  win.setMenuBarVisibility(false)
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win?.hide() } })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}
function showWindow() { if (!win) createWindow(); win!.show(); win!.focus() }

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', showWindow)
  app.whenReady().then(() => {
    settings = loadSettings()
    token = loadToken()
    createWindow(!process.argv.includes('--hidden'))
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }))
    tray.setToolTip('Adastra Social Publisher')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open', click: showWindow },
      { label: 'Check for due posts now', click: () => void cycle(true) },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit() } },
    ]))
    tray.on('click', showWindow)
    if (token) { say('info', `Adastra Social Publisher ${VERSION} started.`); schedule(5) }
  })
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => { /* keep running in the tray */ })
}
