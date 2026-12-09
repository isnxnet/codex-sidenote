/**
 * SideNote MCP-App host for OpenAI Codex.
 *
 * The panel is served as an MCP-App resource. Notes are persisted by the
 * companion MCP server; when the host bridge is unavailable (for example an
 * MCP client that cannot render UI resources), the same UI runs from a local
 * mirror so it never ends up as a dead screen.
 */
import { createSideNote } from '../../shared/ui/app'
import type { SideNoteHandle } from '../../shared/host'
import { MemoryStorageAdapter, type StorageAdapter } from '../../shared/storage'
import { createDefaultDatabase, type Database } from '../../shared/model'
import { detectLanguage, type Language } from '../../shared/i18n'
import styles from '../../shared/styles/sidenote.css'

declare global {
  interface Window {
    __SIDENOTE_TOKEN__?: string
    openai?: Record<string, unknown> & {
      callTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>
      sendFollowUpMessage?: (input: { prompt: string; scrollToBottom?: boolean }) => Promise<void> | void
      theme?: string
      locale?: string
      displayMode?: string
    }
  }
}

const TOKEN = window.__SIDENOTE_TOKEN__ ?? ''
const MIRROR_KEY = 'sidenote.v1'
const MIRROR_BACKUP_KEY = 'sidenote.v1.backup'

interface Pending {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: number
}

let rpcId = 0
const pending = new Map<number, Pending>()
let bridgeReady = false

window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as { jsonrpc?: string; id?: number; result?: unknown; error?: { message?: string } } | null
  if (!data || data.jsonrpc !== '2.0' || typeof data.id !== 'number') return
  const entry = pending.get(data.id)
  if (!entry) return
  pending.delete(data.id)
  clearTimeout(entry.timer)
  if (data.error) entry.reject(new Error(data.error.message ?? 'SideNote bridge error'))
  else entry.resolve(data.result)
})

function request<T>(method: string, params: Record<string, unknown>, timeout = 8000): Promise<T> {
  const id = ++rpcId
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id)
      reject(new Error(`SideNote: ${method} timed out`))
    }, timeout)
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
    window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*')
  })
}

async function initializeBridge(): Promise<void> {
  if (window.openai?.callTool) {
    bridgeReady = true
    return
  }
  const hostContext = {
    theme: window.openai?.theme === 'dark' ? 'dark' : window.openai?.theme === 'light' ? 'light' : undefined,
    displayMode: window.openai?.displayMode ?? 'inline',
    locale: window.openai?.locale ?? navigator.language,
  }
  try {
    await request(
      'ui/initialize',
      {
        protocolVersion: '2025-06-18',
        appInfo: { name: 'sidenote', version: '0.1.0' },
        appCapabilities: { tools: {} },
        hostContext,
      },
      2500,
    )
    bridgeReady = true
    window.parent.postMessage({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, '*')
  } catch {
    bridgeReady = false
  }
}

async function callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (window.openai?.callTool) {
    const raw = (await window.openai.callTool(name, args)) as
      | { structuredContent?: unknown; content?: Array<{ text?: string }> }
      | undefined
    if (raw?.structuredContent) return raw.structuredContent as T
    const text = raw?.content?.[0]?.text
    if (text) return JSON.parse(text) as T
    return raw as T
  }
  const raw = await request<{ structuredContent?: unknown; content?: Array<{ text?: string }>; isError?: boolean }>(
    'tools/call',
    { name, arguments: args },
  )
  if (raw?.isError) throw new Error(raw.content?.[0]?.text ?? 'SideNote tool failed')
  if (raw?.structuredContent) return raw.structuredContent as T
  const text = raw?.content?.[0]?.text
  if (text) return JSON.parse(text) as T
  throw new Error('SideNote: empty tool result')
}

/** Persists through the MCP server and mirrors a copy into this app's storage. */
class BridgeStorageAdapter implements StorageAdapter {
  private previous: string | null = null

  constructor(private readonly memory: MemoryStorageAdapter, private readonly remote: boolean) {}

  async read(): Promise<string | null> {
    const payload = await this.memory.read()
    if (payload) this.previous = localStorage.getItem(MIRROR_KEY)
    return payload
  }

  async write(payload: string): Promise<void> {
    const database = JSON.parse(payload) as Database
    localStorage.setItem(MIRROR_KEY, payload)
    if (this.previous) localStorage.setItem(MIRROR_BACKUP_KEY, this.previous)
    this.previous = payload
    await this.memory.write(payload)
    if (!this.remote) return
    await callTool('sidenote_ui_save', { token: TOKEN, database })
  }

  async readBackup(): Promise<string | null> {
    return localStorage.getItem(MIRROR_BACKUP_KEY)
  }

  async writeBackup(payload: string): Promise<void> {
    localStorage.setItem(MIRROR_BACKUP_KEY, payload)
    await this.write(payload)
  }
}

function applyHostTheme(): void {
  const theme = window.openai?.theme
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme
  window.addEventListener('openai:set_globals', (event) => {
    const detail = (event as CustomEvent<{ globals?: { theme?: string } }>).detail
    const next = detail?.globals?.theme
    if (next === 'dark' || next === 'light') document.documentElement.dataset.theme = next
  })
}

function showBanner(text: string): void {
  const banner = document.createElement('div')
  banner.className = 'sn-offline-banner'
  banner.textContent = text
  banner.style.cssText =
    'position:sticky;top:0;z-index:5;padding:6px 10px;font:12px/1.4 system-ui;background:#f3e6c8;color:#6b5220;border-bottom:1px solid #e4d3ac'
  document.body.prepend(banner)
}

function localMirror(): Database | null {
  try {
    const raw = localStorage.getItem(MIRROR_KEY)
    if (!raw) return null
    return JSON.parse(raw) as Database
  } catch {
    return null
  }
}

async function main(): Promise<void> {
  applyHostTheme()
  document.documentElement.lang = detectLanguage()
  await initializeBridge()

  const root = document.getElementById('sidenote') as HTMLElement
  const memory = new MemoryStorageAdapter()
  let database: Database
  let remote = false
  try {
    if (!bridgeReady) throw new Error('no bridge')
    const loaded = await callTool<{ database: Database }>('sidenote_ui_load', { token: TOKEN })
    database = loaded.database
    remote = true
  } catch {
    database = localMirror() ?? createDefaultDatabase(detectLanguage())
    showBanner('SideNote is running locally in this panel. Notes are kept on this device only.')
  }
  memory.primary = JSON.stringify(database)
  const adapter = new BridgeStorageAdapter(memory, remote)
  const language: Language =
    window.openai?.locale && String(window.openai.locale).toLowerCase().startsWith('zh') ? 'zh' : detectLanguage()

  const handle: SideNoteHandle = createSideNote(root, {
    storage: adapter,
    language,
    hostLabel: 'Codex',
    project: () => null,
    sendToChat: async (text) => {
      const send = window.openai?.sendFollowUpMessage
      if (!send) return 'unavailable'
      try {
        await send.call(window.openai, { prompt: text, scrollToBottom: true })
        return 'sent'
      } catch {
        return 'unavailable'
      }
    },
  })

  void handle
}

const style = document.createElement('style')
style.textContent = styles
document.head.append(style)
main().catch((error: unknown) => {
  const root = document.getElementById('sidenote')
  if (root) root.textContent = `SideNote failed to start: ${error instanceof Error ? error.message : String(error)}`
})
