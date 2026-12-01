/**
 * Bridge to a headless `opencode serve`, so Capri can act as an architect over her own
 * opencode sessions. One server is started lazily and shared; each project (a directory) gets
 * its own opencode session, tracked here and persisted, so she can come back to it and keep
 * directing it. All her calls to opencode go through this file.
 *
 * Talks only to opencode's local HTTP API:
 *   POST /session?directory=<dir>            { title }            -> { id }
 *   POST /session/{id}/message?directory=    { parts:[{type:'text',text}] } -> message
 *   GET  /session/{id}/message?directory=    -> history
 *   GET  /session/status                     -> running state
 *   POST /session/{id}/abort
 */
import { app } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

export interface OcSession {
  id: string
  directory: string
  title: string
  createdAt: number
}

interface Persisted {
  port: number
  sessions: OcSession[]
}

interface OcTextPart {
  type: string
  text?: string
}

interface OcMessageResponse {
  parts?: OcTextPart[]
  info?: { role?: string; error?: unknown }
}

const DEFAULT_PORT = 4097

class OpencodeBridge {
  private static instance: OpencodeBridge
  private proc: ChildProcess | null = null
  private port = DEFAULT_PORT
  private starting: Promise<boolean> | null = null
  private sessions: OcSession[] = []
  private loaded = false

  public static getInstance(): OpencodeBridge {
    if (!OpencodeBridge.instance) OpencodeBridge.instance = new OpencodeBridge()
    return OpencodeBridge.instance
  }

  private storeFile(): string {
    return path.join(app.getPath('userData'), 'capri_opencode.json')
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const data = JSON.parse(fs.readFileSync(this.storeFile(), 'utf-8')) as Partial<Persisted>
      if (Array.isArray(data.sessions)) this.sessions = data.sessions.filter((s) => s && s.id && s.directory)
      if (typeof data.port === 'number' && data.port > 0) this.port = data.port
    } catch {
      // first run
    }
  }

  private save(): void {
    try {
      const data: Persisted = { port: this.port, sessions: this.sessions }
      fs.writeFileSync(this.storeFile(), JSON.stringify(data, null, 2), 'utf-8')
    } catch {
      // ignore: not fatal
    }
  }

  private base(): string {
    return `http://127.0.0.1:${this.port}`
  }

  private async healthy(): Promise<boolean> {
    try {
      const res = await fetch(`${this.base()}/session/status`, { signal: AbortSignal.timeout(1500) })
      return res.ok
    } catch {
      return false
    }
  }

  /** Starts (or reuses) the opencode server. Returns true when it's answering. */
  public async ensureServer(): Promise<{ ok: boolean; message: string }> {
    this.load()
    if (await this.healthy()) return { ok: true, message: 'opencode server already running' }
    if (this.starting) {
      const ok = await this.starting
      return { ok, message: ok ? 'opencode server started' : 'opencode server failed to start' }
    }
    this.starting = this.spawnServer()
    const ok = await this.starting
    this.starting = null
    return { ok, message: ok ? `opencode server started on port ${this.port}` : 'opencode server failed to start (is opencode installed?)' }
  }

  private async spawnServer(): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        this.proc = spawn('opencode', ['serve', '--port', String(this.port)], {
          env: { ...process.env, OPENCODE_SERVER_PASSWORD: '' },
          stdio: 'ignore',
          detached: false
        })
      } catch {
        return resolve(false)
      }
      this.proc.on('exit', () => { this.proc = null })
      this.proc.on('error', () => { this.proc = null })
      // Poll until it answers (up to ~15s)
      let tries = 0
      const timer = setInterval(async () => {
        tries++
        if (await this.healthy()) {
          clearInterval(timer)
          resolve(true)
        } else if (tries >= 30) {
          clearInterval(timer)
          resolve(false)
        }
      }, 500)
    })
  }

  public async stopServer(): Promise<void> {
    if (this.proc) {
      try { this.proc.kill('SIGTERM') } catch {}
      this.proc = null
    }
  }

  /** The session for a directory, created the first time. */
  public async sessionFor(directory: string, title?: string): Promise<{ ok: boolean; session?: OcSession; message: string }> {
    this.load()
    const dir = path.resolve(directory.replace(/^~(?=$|\/)/, app.getPath('home')))
    const existing = this.sessions.find((s) => s.directory === dir)
    if (existing) return { ok: true, session: existing, message: `reusing session for ${dir}` }
    const started = await this.ensureServer()
    if (!started.ok) return { ok: false, message: started.message }
    try {
      const res = await fetch(`${this.base()}/session?directory=${encodeURIComponent(dir)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title || `Capri · ${path.basename(dir)}` }),
        signal: AbortSignal.timeout(20000)
      })
      if (!res.ok) return { ok: false, message: `opencode refused the session (HTTP ${res.status})` }
      const data = (await res.json()) as { id?: string }
      if (!data.id) return { ok: false, message: 'opencode returned no session id' }
      const session: OcSession = { id: data.id, directory: dir, title: title || path.basename(dir), createdAt: Date.now() }
      this.sessions.push(session)
      this.save()
      return { ok: true, session, message: `created session for ${dir}` }
    } catch (e: any) {
      return { ok: false, message: `could not create opencode session: ${e?.message || e}` }
    }
  }

  public listSessions(): OcSession[] {
    this.load()
    return [...this.sessions]
  }

  /**
   * Sends a prompt to the project's session and returns opencode's reply text. The prompt is passed
   * whole (no length cap here): a task brief for another agent must stay complete. Waits up to
   * `timeoutMs` (default 10 min) for the agent to finish.
   */
  public async prompt(
    directory: string,
    text: string,
    opts: { title?: string; timeoutMs?: number } = {}
  ): Promise<{ ok: boolean; reply: string; session?: OcSession; message: string }> {
    const brief = String(text || '')
    if (!brief.trim()) return { ok: false, reply: '', message: 'empty prompt' }
    const s = await this.sessionFor(directory, opts.title)
    if (!s.ok || !s.session) return { ok: false, reply: '', message: s.message }
    const dir = s.session.directory
    try {
      const res = await fetch(`${this.base()}/session/${s.session.id}/message?directory=${encodeURIComponent(dir)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parts: [{ type: 'text', text: brief }] }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10 * 60 * 1000)
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return { ok: false, reply: '', session: s.session, message: `opencode error (HTTP ${res.status}): ${body.slice(0, 300)}` }
      }
      const data = (await res.json()) as OcMessageResponse
      const reply = (data.parts || [])
        .filter((p) => p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text as string)
        .join('\n')
        .trim()
      if (!reply) {
        const errInfo = data.info?.error ? ` (opencode reported: ${JSON.stringify(data.info.error).slice(0, 200)})` : ''
        return { ok: false, reply: '', session: s.session, message: `opencode returned no text${errInfo}` }
      }
      return { ok: true, reply, session: s.session, message: 'ok' }
    } catch (e: any) {
      return { ok: false, reply: '', session: s.session, message: `opencode request failed: ${e?.message || e}` }
    }
  }

  /** Running state of every session (or one directory). */
  public async status(directory?: string): Promise<{ ok: boolean; output: string }> {
    const started = await this.ensureServer()
    if (!started.ok) return { ok: false, output: started.message }
    try {
      const res = await fetch(`${this.base()}/session/status`, { signal: AbortSignal.timeout(5000) })
      const data = res.ok ? ((await res.json()) as Record<string, unknown>) : {}
      const lines = this.listSessions().map((s) => {
        const st = data[s.id]
        const state = st ? JSON.stringify(st).slice(0, 80) : 'idle/unknown'
        return `- ${s.directory}  (session ${s.id.slice(0, 12)}…)  ${state}`
      })
      const header = lines.length ? 'Your opencode sessions:' : 'No opencode sessions yet.'
      return { ok: true, output: `${header}\n${lines.join('\n')}${Object.keys(data).length ? '\n\nLive status: ' + JSON.stringify(data).slice(0, 400) : ''}` }
    } catch (e: any) {
      return { ok: false, output: `could not read status: ${e?.message || e}` }
    }
  }

  public async abort(directory: string): Promise<{ ok: boolean; message: string }> {
    this.load()
    const dir = path.resolve(directory.replace(/^~(?=$|\/)/, app.getPath('home')))
    const s = this.sessions.find((x) => x.directory === dir)
    if (!s) return { ok: false, message: `no session for ${dir}` }
    try {
      const res = await fetch(`${this.base()}/session/${s.id}/abort?directory=${encodeURIComponent(dir)}`, { method: 'POST', signal: AbortSignal.timeout(10000) })
      return { ok: res.ok, message: res.ok ? `stopped the agent in ${dir}` : `abort failed (HTTP ${res.status})` }
    } catch (e: any) {
      return { ok: false, message: `abort failed: ${e?.message || e}` }
    }
  }
}

export const opencodeBridge = OpencodeBridge.getInstance()
