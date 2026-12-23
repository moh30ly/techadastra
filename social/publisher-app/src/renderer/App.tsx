import React, { useEffect, useMemo, useState } from 'react'
import type { Card, EngineState, Platform, Post, Settings } from '../preload/index'
import logo from './logo.png'

const P = window.publisher
const NAMES: Record<Platform, string> = { x: 'X', linkedin: 'LinkedIn', instagram: 'Instagram' }
const LIMITS: Record<Platform, number> = { x: 280, linkedin: 3000, instagram: 2200 }
const ALL: Platform[] = ['linkedin', 'x', 'instagram']
const LANGS = { en: 'English', tr: 'Türkçe', de: 'Deutsch' } as Record<string, string>
const STATUS: Record<string, string> = { draft: 'Waiting for review', changes: 'Change requested', approved: 'Scheduled', rejected: 'Rejected', publishing: 'Posting…', published: 'Posted', failed: 'Failed', missed: 'Missed' }

// X counts every link as 23 characters and most emoji as 2 (same rule as the server).
function xLength(text: string) {
  const urls = text.match(/https?:\/\/\S+/g) || []
  let t = text
  for (const u of urls) t = t.replace(u, '')
  let n = urls.length * 23
  for (const ch of t) n += (ch.codePointAt(0) || 0) > 0x2fff ? 2 : 1
  return n
}
const lengthFor = (p: Platform, text: string) => (p === 'x' ? xLength(text) : [...text].length)
const pad = (n: number) => String(n).padStart(2, '0')
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const addDays = (day: string, n: number) => { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDay(d) }
const mondayOf = (day: string) => { const d = new Date(day + 'T12:00:00'); return addDays(day, -((d.getDay() + 6) % 7)) }
const dayTitle = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
// Errors from the background process arrive as "Error invoking remote method 'x': Error: message".
const errText = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }

type View = 'write' | 'week' | 'accounts' | 'activity' | 'settings'
type Draft = { id: string | null; platforms: Platform[]; lang: string; text: string; card: Card; day: string; time: string }
const emptyDraft = (): Draft => ({ id: null, platforms: ['linkedin', 'x'], lang: 'en', text: '', card: { title: '', sub: '', style: 'navy' }, day: isoDay(new Date()), time: '13:20' })

export default function App() {
  const [session, setSession] = useState<{ loggedIn: boolean; server: string } | null>(null)
  const [server, setServer] = useState('https://www.techadastra.com')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [view, setView] = useState<View>('write')
  const [engine, setEngine] = useState<EngineState | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft())

  useEffect(() => { P.getSession().then((s) => { setSession(s); setServer(s.server) }) }, [])
  useEffect(() => { P.engine.get().then(setEngine); return P.engine.onChange(setEngine) }, [])

  async function doLogin(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg('')
    try { const r = await P.login({ server, token }); setSession({ loggedIn: true, server: r.server }); setToken('') } catch (err: any) { setMsg(errText(err)) } finally { setBusy(false) }
  }
  async function doLogout() { await P.logout(); setSession({ loggedIn: false, server }) }

  if (!session) return <div className="center muted">Loading…</div>
  if (!session.loggedIn) {
    return (
      <div className="login-wrap">
        <form className="login" onSubmit={doLogin}>
          <img src={logo} className="login-logo" alt="" />
          <div className="brand">Adastra <span>Social</span></div>
          <label>Website</label>
          <input value={server} onChange={(e) => setServer(e.target.value)} />
          <label>Access key</label>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="SOCIAL_AGENT_TOKEN from the server's .env" autoFocus />
          <button className="btn" disabled={busy || !token}>{busy ? 'Signing in…' : 'Sign in'}</button>
          {msg && <div className="err">{msg}</div>}
          <div className="hint">The key is stored encrypted on this PC.</div>
        </form>
      </div>
    )
  }

  const edit = (p: Post) => {
    setDraft({ id: p.id, platforms: [p.platform], lang: p.lang, text: p.text, card: p.card || { title: '', sub: '', style: 'navy' }, day: p.day, time: p.time })
    setView('write')
  }

  return (
    <div className="app">
      <header className="hdr">
        <div className="hdr-left"><img src={logo} className="hdr-logo" alt="" /><div className="brand sm">Adastra <span>Social Publisher</span></div></div>
        <div className="hdr-right">
          {engine && <EngineChip engine={engine} />}
          <button className="link" onClick={doLogout}>Sign out</button>
        </div>
      </header>
      <div className="body">
        <nav className="side">
          <button className="new" onClick={() => { setDraft(emptyDraft()); setView('write') }}>+ New post</button>
          {([['write', 'Write'], ['week', 'This week'], ['accounts', 'Accounts'], ['activity', 'Activity'], ['settings', 'Settings']] as [View, string][]).map(([v, label]) => (
            <button key={v} className={`nav ${view === v ? 'on' : ''}`} onClick={() => setView(v)}>{label}</button>
          ))}
          <div className="grow" />
          {engine && <NetStatus engine={engine} onFix={() => setView('accounts')} />}
        </nav>
        <main className="main">
          {view === 'write' && <Write draft={draft} setDraft={setDraft} onDone={() => setView('week')} />}
          {view === 'week' && <Week onEdit={edit} />}
          {view === 'accounts' && engine && <Accounts engine={engine} />}
          {view === 'activity' && engine && <Activity engine={engine} />}
          {view === 'settings' && engine && <SettingsView engine={engine} onLogout={doLogout} />}
        </main>
      </div>
    </div>
  )
}

function EngineChip({ engine }: { engine: EngineState }) {
  const cls = engine.busy ? 'busy' : !engine.autoPost ? 'off' : engine.lastError ? 'bad' : 'ok'
  const text = engine.busy || (!engine.autoPost ? 'Automatic posting paused' : engine.lastError ? 'Server not reachable' : `Automatic posting on${engine.lastPoll ? ` · checked ${ago(engine.lastPoll)}` : ''}`)
  return <span className={`chip ${cls}`}><i />{text}</span>
}

function NetStatus({ engine, onFix }: { engine: EngineState; onFix: () => void }) {
  return (
    <div className="nets">
      {ALL.map((p) => {
        const s = engine.status[p]
        const cls = !s ? 'unk' : s.state === 'ok' ? 'ok' : s.state === 'needs-login' ? 'bad' : 'warn'
        return (
          <button key={p} className="net" onClick={onFix} title={s?.message || ''}>
            <span className={`dot ${cls}`} />{NAMES[p]}<span className="muted sm">{!s ? 'not used yet' : s.state === 'ok' ? 'ok' : s.state === 'needs-login' ? 'log in' : 'problem'}</span>
          </button>
        )
      })}
    </div>
  )
}

// ── Write ───────────────────────────────────────────────────────────────────
function Write({ draft, setDraft, onDone }: { draft: Draft; setDraft: (d: Draft) => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [preview, setPreview] = useState('')
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })
  const hasIg = draft.platforms.includes('instagram')

  useEffect(() => {
    if (!hasIg || !draft.card.title.trim()) { setPreview(''); return }
    const t = setTimeout(() => { P.cardPreview(draft.card).then(setPreview).catch(() => setPreview('')) }, 500)
    return () => clearTimeout(t)
  }, [hasIg, draft.card.title, draft.card.sub, draft.card.style])

  const problems = useMemo(() => {
    const out: string[] = []
    if (!draft.platforms.length) out.push('Pick at least one network.')
    if (!draft.text.trim()) out.push('Write the text.')
    for (const p of draft.platforms) { const n = lengthFor(p, draft.text); if (n > LIMITS[p]) out.push(`${NAMES[p]}: ${n}/${LIMITS[p]} characters, too long.`) }
    if (hasIg && !draft.card.title.trim()) out.push('Instagram needs an image title.')
    return out
  }, [draft, hasIg])

  async function save(now: boolean) {
    setBusy(true); setMsg('')
    try {
      if (draft.id) {
        await P.posts.update(draft.id, { text: draft.text, day: draft.day, time: draft.time, ...(hasIg ? { card: draft.card } : {}) })
        if (now) await P.posts.update(draft.id, { now: true })
      } else {
        for (const p of draft.platforms) {
          await P.posts.create({ platform: p, lang: draft.lang, text: draft.text, day: now ? isoDay(new Date()) : draft.day, time: now ? `${pad(new Date().getHours())}:${pad(new Date().getMinutes())}` : draft.time, card: p === 'instagram' ? draft.card : null, now })
        }
      }
      setMsg(now ? '✓ Sent. It goes out within a few minutes (watch Activity).' : '✓ Scheduled.')
      setDraft(emptyDraft())
      setTimeout(onDone, 900)
    } catch (e: any) { setMsg(errText(e)) } finally { setBusy(false) }
  }

  return (
    <div className="write">
      <h1>{draft.id ? 'Edit post' : 'New post'}</h1>
      <div className="row">
        {ALL.map((p) => (
          <button key={p} disabled={!!draft.id} className={`pick ${draft.platforms.includes(p) ? 'on' : ''}`}
            onClick={() => set({ platforms: draft.platforms.includes(p) ? draft.platforms.filter((x) => x !== p) : [...draft.platforms, p] })}>{NAMES[p]}</button>
        ))}
        <select value={draft.lang} onChange={(e) => set({ lang: e.target.value })} disabled={!!draft.id}>
          {Object.entries(LANGS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <textarea className="text" value={draft.text} onChange={(e) => set({ text: e.target.value })} placeholder="What do you want to say? Write it like a person, not an ad." />
      <div className="counts">
        {draft.platforms.map((p) => { const n = lengthFor(p, draft.text); return <span key={p} className={n > LIMITS[p] ? 'over' : ''}>{NAMES[p]} {n}/{LIMITS[p]}</span> })}
      </div>
      {hasIg && (
        <div className="ig">
          <div className="ig-fields">
            <h3>Instagram image</h3>
            <label>Title (big text on the image)<input value={draft.card.title} maxLength={90} onChange={(e) => set({ card: { ...draft.card, title: e.target.value } })} /></label>
            <label>Subtitle<input value={draft.card.sub} maxLength={120} onChange={(e) => set({ card: { ...draft.card, sub: e.target.value } })} /></label>
            <label>Style
              <select value={draft.card.style} onChange={(e) => set({ card: { ...draft.card, style: e.target.value as Card['style'] } })}>
                <option value="navy">Navy</option><option value="white">White</option><option value="gold">Gold</option>
              </select>
            </label>
          </div>
          <div className="ig-prev">{preview ? <img src={preview} alt="Instagram image preview" /> : <div className="ph">Preview appears when you type a title</div>}</div>
        </div>
      )}
      <div className="sched">
        <label>Day<input type="date" value={draft.day} onChange={(e) => set({ day: e.target.value })} /></label>
        <label>Time (Istanbul)<input type="time" value={draft.time} onChange={(e) => set({ time: e.target.value })} /></label>
      </div>
      {problems.length > 0 && <div className="warnbox">{problems.map((p) => <div key={p}>{p}</div>)}</div>}
      <div className="row actions">
        <button className="btn" disabled={busy || problems.length > 0} onClick={() => save(true)}>Publish now</button>
        <button className="btn ghost" disabled={busy || problems.length > 0} onClick={() => save(false)}>{draft.id ? 'Save' : 'Schedule'}</button>
        {draft.id && <button className="link" onClick={() => setDraft(emptyDraft())}>Cancel</button>}
      </div>
      {msg && <div className={msg.startsWith('✓') ? 'okmsg' : 'err'}>{msg}</div>}
      <p className="muted sm">Each network has a daily limit (set on the server). A post over the limit waits for the next day's slot.</p>
    </div>
  )
}

// ── This week ───────────────────────────────────────────────────────────────
function Week({ onEdit }: { onEdit: (p: Post) => void }) {
  const [monday, setMonday] = useState(mondayOf(isoDay(new Date())))
  const [posts, setPosts] = useState<Post[]>([])
  const [filter, setFilter] = useState<'all' | Platform>('all')
  const [msg, setMsg] = useState('')
  const load = () => P.posts.list(monday, addDays(monday, 6)).then((r) => setPosts(r.posts)).catch((e) => setMsg(errText(e)))
  useEffect(() => { void load() }, [monday])
  useEffect(() => { const t = setInterval(load, 30000); return () => clearInterval(t) }, [monday])

  async function act(id: string, b: Parameters<typeof P.posts.update>[1], ok: string) {
    try { await P.posts.update(id, b); setMsg(ok); await load() } catch (e: any) { setMsg(errText(e)) }
  }
  const shown = posts.filter((p) => filter === 'all' || p.platform === filter)
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i))
  const time = (p: Post) => new Date(p.scheduled_at).toLocaleTimeString('en-GB', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' })

  return (
    <div>
      <div className="row weekbar">
        <button className="btn ghost sq" onClick={() => setMonday(addDays(monday, -7))}>‹</button>
        <h1 className="wk">{dayTitle(monday).replace(/^\w+ /, '')} – {dayTitle(addDays(monday, 6)).replace(/^\w+ /, '')}</h1>
        <button className="btn ghost sq" onClick={() => setMonday(addDays(monday, 7))}>›</button>
        <div className="grow" />
        {(['all', ...ALL] as const).map((f) => <button key={f} className={`pick ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : NAMES[f]}</button>)}
      </div>
      {msg && <div className="okmsg">{msg}</div>}
      {days.map((d) => {
        const list = shown.filter((p) => p.day === d)
        if (!list.length) return null
        return (
          <section key={d}>
            <h2>{dayTitle(d)}</h2>
            <div className="cards">
              {list.map((p) => {
                const done = p.status === 'published' && p.remote_url !== 'dry-run'
                return (
                  <article key={p.id} className={`post ${p.status}`}>
                    <div className="ph"><span className={`badge ${p.platform}`}>{NAMES[p.platform]}</span><span className="muted sm">{time(p)} · {LANGS[p.lang] || p.lang}</span><span className={`pill ${p.status}`}>{STATUS[p.status] || p.status}</span></div>
                    {p.card && <div className="cardline">🖼 {p.card.title}</div>}
                    <div className="ptext">{p.text}</div>
                    {p.last_error && !done && <div className="perr">{p.last_error}</div>}
                    <div className="pacts">
                      {done ? (p.remote_url ? <button className="link" onClick={() => P.openExternal(p.remote_url!)}>View the post</button> : <span className="muted sm">Posted</span>) : (
                        <>
                          <button className="link" onClick={() => onEdit(p)}>Edit</button>
                          {p.status !== 'publishing' && <button className="link" onClick={() => act(p.id, { now: true }, 'It goes out within a few minutes.')}>Publish now</button>}
                          {p.status === 'rejected'
                            ? <button className="link" onClick={() => act(p.id, { status: 'approved' }, 'Scheduled again.')}>Restore</button>
                            : p.status !== 'publishing' && <button className="link danger" onClick={() => act(p.id, { status: 'rejected' }, 'Rejected. It will not go out.')}>Reject</button>}
                          {['failed', 'missed'].includes(p.status) && <button className="link" onClick={() => act(p.id, { posted: true }, 'Marked as posted.')}>Mark as posted</button>}
                        </>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        )
      })}
      {!shown.length && <p className="muted">Nothing this week. Press "+ New post" to write one.</p>}
    </div>
  )
}

// ── Accounts ────────────────────────────────────────────────────────────────
function Accounts({ engine }: { engine: EngineState }) {
  const [msg, setMsg] = useState('')
  const run = async (fn: () => Promise<unknown>) => { setMsg(''); try { await fn() } catch (e: any) { setMsg(errText(e)) } }
  return (
    <div className="accounts">
      <h1>Accounts</h1>
      <p className="muted">The app posts through a normal Edge window where you are logged in. It never sees your passwords. Log in once; the logins are kept on this PC.</p>
      <button className="btn" disabled={!!engine.busy} onClick={() => run(P.engine.openLogin)}>Open the login window</button>
      <p className="muted sm">Log in to X, LinkedIn (a profile that is an admin of the company page) and Instagram as Adastra, then close the window.</p>
      <div className="acc-grid">
        {ALL.map((p) => {
          const s = engine.status[p]
          return (
            <div key={p} className="acc">
              <h3><span className={`dot ${!s ? 'unk' : s.state === 'ok' ? 'ok' : s.state === 'needs-login' ? 'bad' : 'warn'}`} />{NAMES[p]}</h3>
              <p className="sm">{!s ? 'Not used yet. Press Test after logging in.' : s.state === 'ok' ? `Working (${ago(s.at)}).` : s.message}</p>
              <button className="btn ghost" disabled={!!engine.busy} onClick={() => run(() => P.engine.test(p))}>Test (posts nothing)</button>
            </div>
          )
        })}
      </div>
      <button className="link" onClick={() => P.engine.openScreenshots()}>Open the screenshots folder</button>
      {msg && <div className="err">{msg}</div>}
    </div>
  )
}

// ── Activity ────────────────────────────────────────────────────────────────
function Activity({ engine }: { engine: EngineState }) {
  return (
    <div>
      <div className="row"><h1>Activity</h1><div className="grow" /><button className="btn ghost" disabled={!!engine.busy} onClick={() => P.engine.checkNow()}>Check for due posts now</button></div>
      <div className="log">
        {engine.log.length ? engine.log.map((l, i) => (
          <div key={i} className={`ll ${l.level}`}><span className="muted">{new Date(l.at).toLocaleString('en-GB')}</span> {l.text}</div>
        )) : <p className="muted">Nothing yet.</p>}
      </div>
    </div>
  )
}

// ── Settings ────────────────────────────────────────────────────────────────
function SettingsView({ engine, onLogout }: { engine: EngineState; onLogout: () => void }) {
  const [s, setS] = useState<Settings | null>(null)
  const [msg, setMsg] = useState('')
  useEffect(() => { P.settings.get().then(setS) }, [])
  if (!s) return null
  const save = async (patch: Partial<Settings>) => { setS(await P.settings.set(patch)); setMsg('✓ Saved') }
  return (
    <div className="settings">
      <h1>Settings</h1>
      <label className="toggle"><input type="checkbox" checked={engine.autoPost} onChange={(e) => P.engine.setAuto(e.target.checked)} /> Post automatically when a post's time comes</label>
      <label className="toggle"><input type="checkbox" checked={s.startWithWindows} onChange={(e) => save({ startWithWindows: e.target.checked })} /> Start with Windows (in the background, in the tray)</label>
      <label>Browser
        <select value={s.browser} onChange={(e) => save({ browser: e.target.value as Settings['browser'] })}><option value="msedge">Microsoft Edge</option><option value="chrome">Google Chrome</option></select>
      </label>
      <label>LinkedIn company page admin address
        <input defaultValue={s.linkedinPageAdminUrl} onBlur={(e) => e.target.value !== s.linkedinPageAdminUrl && save({ linkedinPageAdminUrl: e.target.value.trim() })} />
      </label>
      <p className="muted sm">Paste your company page address (e.g. https://www.linkedin.com/company/adastra-tech-and-consultancy). The app opens its admin view by itself; the profile you logged in with must be an admin of the page.</p>
      <label>Website<input value={s.server} disabled /></label>
      {msg && <div className="okmsg">{msg}</div>}
      <p className="muted sm">Closing the window keeps the app running in the tray so posts still go out. To quit, right-click the tray icon → Quit. Version {engine.version}.</p>
      <button className="link danger" onClick={onLogout}>Sign out</button>
    </div>
  )
}
