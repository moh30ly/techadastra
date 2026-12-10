import { contextBridge, ipcRenderer } from 'electron'

export type Platform = 'x' | 'linkedin' | 'instagram'
export type Card = { title: string; sub: string; style: 'navy' | 'white' | 'gold' }
export type Post = {
  id: string; platform: Platform; lang: string; day: string; time: string; scheduled_at: string; text: string; card: Card | null
  status: string; source: string; last_error: string | null; remote_url: string | null; remote_id: string | null
}
export type EngineState = {
  autoPost: boolean; busy: string; lastPoll: number; lastError: string; version: string
  status: Record<string, { state: string; message: string; at: number }>
  log: { at: number; level: 'info' | 'warn' | 'error'; text: string }[]
}
export type Settings = { server: string; linkedinPageAdminUrl: string; browser: 'msedge' | 'chrome'; autoPost: boolean; startWithWindows: boolean }

const publisher = {
  getSession: () => ipcRenderer.invoke('session:get') as Promise<{ loggedIn: boolean; server: string }>,
  login: (a: { server: string; token: string }) => ipcRenderer.invoke('auth:login', a) as Promise<{ server: string }>,
  logout: () => ipcRenderer.invoke('auth:logout'),
  posts: {
    list: (from: string, to: string) => ipcRenderer.invoke('posts:list', { from, to }) as Promise<{ posts: Post[]; timezone: string; today: string; perDay: Record<string, number> }>,
    create: (p: { platform: Platform; lang: string; text: string; day: string; time: string; card?: Card | null; now?: boolean }) => ipcRenderer.invoke('posts:create', p) as Promise<{ post: Post }>,
    update: (id: string, b: Partial<{ text: string; day: string; time: string; card: Card; status: 'approved' | 'rejected'; now: boolean; posted: boolean }>) =>
      ipcRenderer.invoke('posts:update', { id, ...b }) as Promise<{ post: Post }>,
  },
  cardPreview: (card: Card) => ipcRenderer.invoke('card:preview', card) as Promise<string>,
  engine: {
    get: () => ipcRenderer.invoke('engine:get') as Promise<EngineState>,
    setAuto: (on: boolean) => ipcRenderer.invoke('engine:setAuto', on) as Promise<EngineState>,
    checkNow: () => ipcRenderer.invoke('engine:checkNow'),
    openLogin: () => ipcRenderer.invoke('engine:openLogin'),
    test: (p: Platform) => ipcRenderer.invoke('engine:test', p) as Promise<{ ok: boolean; error?: string }>,
    openScreenshots: () => ipcRenderer.invoke('engine:openScreenshots'),
    // Fires whenever posting status or the activity log changes; returns an unsubscribe function.
    onChange: (cb: (s: EngineState) => void) => {
      const h = (_e: unknown, s: EngineState) => cb(s)
      ipcRenderer.on('engine', h)
      return () => { ipcRenderer.removeListener('engine', h) }
    },
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get') as Promise<Settings>,
    set: (patch: Partial<Settings>) => ipcRenderer.invoke('settings:set', patch) as Promise<Settings>,
  },
  openExternal: (url: string) => ipcRenderer.invoke('open:external', url) as Promise<boolean>,
}

contextBridge.exposeInMainWorld('publisher', publisher)
export type PublisherAPI = typeof publisher
