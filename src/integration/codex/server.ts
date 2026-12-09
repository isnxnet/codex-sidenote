/**
 * SideNote MCP server for OpenAI Codex.
 *
 * Speaks newline-delimited JSON-RPC on stdio, exposes the MCP-App resource that
 * renders the shared notepad UI, and offers optional AI tools. The file store is
 * a small, versioned, atomically written JSON database with rotating backups —
 * no native dependencies and no network access.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  createDefaultDatabase,
  createNote,
  DATA_VERSION,
  notePreview,
  type Database,
  type Note,
} from '../../shared/model'
import { markdownToHtml } from '../../shared/html'
import { uid } from '../../shared/util'

const SERVER_VERSION = '0.1.0'
const PROTOCOL_VERSION = '2025-06-18'
const UI_URI = 'ui://sidenote/panel.html'
const HOME = process.env.SIDENOTE_HOME || path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sidenote')
const TOKEN = crypto.randomBytes(18).toString('hex')

interface StoredState {
  revision: number
}

class Store {
  private dir = HOME
  private db: Database | null = null
  private revision = 0
  private loaded = false

  private file(name: string): string {
    return path.join(this.dir, name)
  }

  async init(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    await fs.mkdir(this.dir, { recursive: true })
    const primary = await readJson(this.file('notes.json'))
    let db = normalize(primary?.data)
    if (!db && primary?.raw) await this.quarantine(primary.raw, 'primary')
    if (!db) {
      for (const name of ['notes.backup.json', 'notes.backup2.json']) {
        const backup = await readJson(this.file(name))
        db = normalize(backup?.data)
        if (db) break
      }
    }
    const state = await readJson(this.file('state.json'))
    this.revision = typeof state?.data === 'object' && state?.data && typeof (state.data as StoredState).revision === 'number'
      ? (state.data as StoredState).revision
      : 0
    this.db = db ?? createDefaultDatabase('en')
    if (!db) await this.persist(this.db)
  }

  async get(): Promise<Database> {
    await this.init()
    return this.db as Database
  }

  async update(mutator: (db: Database) => void): Promise<Database> {
    const db = await this.get()
    mutator(db)
    this.revision += 1
    await this.persist(db)
    return db
  }

  async replace(db: Database): Promise<Database> {
    await this.init()
    this.db = db
    this.revision += 1
    await this.persist(db)
    return db
  }

  getRevision(): number {
    return this.revision
  }

  private async persist(db: Database): Promise<void> {
    const payload = JSON.stringify({ ...db, version: DATA_VERSION }, null, 2)
    await atomicWrite(this.file('notes.json'), payload)
    await atomicWrite(this.file('notes.backup.json'), payload)
    await atomicWrite(this.file('state.json'), JSON.stringify({ revision: this.revision } satisfies StoredState))
  }

  private async quarantine(raw: string, reason: string): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    try {
      await fs.writeFile(this.file(`corrupt-${reason}-${stamp}.json`), raw)
      await fs.rename(this.file('notes.json'), this.file(`notes.invalid-${stamp}.json`))
    } catch {
      /* best effort */
    }
  }
}

async function readJson(file: string): Promise<{ raw: string; data: unknown } | null> {
  try {
    const raw = await fs.readFile(file, 'utf8')
    try {
      return { raw, data: JSON.parse(raw) }
    } catch {
      return { raw, data: null }
    }
  } catch {
    return null
  }
}

async function atomicWrite(file: string, payload: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, payload, 'utf8')
  await fs.rename(tmp, file)
}

const store = new Store()

/* ------------------------------------------------------------------ */
/* Tool definitions                                                    */
/* ------------------------------------------------------------------ */

type Visibility = 'model' | 'app'

interface ToolDefinition {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  visibility: Visibility[]
  gated?: boolean
}

const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

const tools: ToolDefinition[] = [
  {
    name: 'sidenote_ui_load',
    title: 'Load SideNote data',
    description: 'Internal: load the notepad database for the SideNote panel.',
    inputSchema: object({ token: { type: 'string' } }, ['token']),
    visibility: ['app'],
  },
  {
    name: 'sidenote_ui_save',
    title: 'Save SideNote data',
    description: 'Internal: persist the notepad database from the SideNote panel.',
    inputSchema: object(
      { token: { type: 'string' }, database: { type: 'object' } },
      ['token', 'database'],
    ),
    visibility: ['app'],
  },
  {
    name: 'sidenote_open',
    title: 'Open SideNote',
    description: 'Open the SideNote notepad panel: notes, categories, and task checklists.',
    inputSchema: object({}),
    visibility: ['model', 'app'],
  },
  {
    name: 'sidenote_list_notes',
    title: 'List SideNote notes',
    description: 'List notes (id, title, category, tags, project, preview). Requires the user to enable AI access in SideNote settings.',
    inputSchema: object({
      query: { type: 'string' },
      category: { type: 'string' },
      project: { type: 'string' },
      includeTrash: { type: 'boolean' },
    }),
    visibility: ['model'],
    gated: true,
  },
  {
    name: 'sidenote_read_note',
    title: 'Read a SideNote note',
    description: 'Read one note by id, including its full rich-text body. Requires AI access.',
    inputSchema: object({ id: { type: 'string' } }, ['id']),
    visibility: ['model'],
    gated: true,
  },
  {
    name: 'sidenote_create_note',
    title: 'Create a SideNote note',
    description: 'Create a note. `body` accepts Markdown. Requires AI access.',
    inputSchema: object({
      title: { type: 'string' },
      body: { type: 'string' },
      category: { type: 'string' },
      project: { type: 'string' },
    }),
    visibility: ['model'],
    gated: true,
  },
  {
    name: 'sidenote_update_note',
    title: 'Update a SideNote note',
    description: 'Update a note title/body/category/project/pin. `body` replaces the whole body and accepts Markdown. Requires AI access.',
    inputSchema: object({
      id: { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
      category: { type: 'string' },
      project: { type: 'string' },
      pinned: { type: 'boolean' },
    }, ['id']),
    visibility: ['model'],
    gated: true,
  },
  {
    name: 'sidenote_list_tasks',
    title: 'List SideNote tasks',
    description: 'List checklist items across notes (open/done/today/overdue). Requires AI access.',
    inputSchema: object({ filter: { type: 'string', enum: ['all', 'open', 'done', 'today', 'overdue'] } }),
    visibility: ['model'],
    gated: true,
  },
  {
    name: 'sidenote_update_task',
    title: 'Update a SideNote task',
    description: 'Change a checklist item text, completion, due date (YYYY-MM-DD) or priority (low/medium/high). Requires AI access.',
    inputSchema: object({
      noteId: { type: 'string' },
      taskId: { type: 'string' },
      text: { type: 'string' },
      checked: { type: 'boolean' },
      due: { type: ['string', 'null'] },
      priority: { type: ['string', 'null'], enum: ['low', 'medium', 'high', null] },
    }, ['noteId', 'taskId']),
    visibility: ['model'],
    gated: true,
  },
]

function toolResult(payload: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...extra,
  }
}

function errorResult(message: string): Record<string, unknown> {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function assertToken(args: Record<string, unknown>): void {
  if (typeof args.token !== 'string' || args.token !== TOKEN) throw new Error('SideNote: invalid panel token')
}

async function requireAi(): Promise<Database | null> {
  const db = await store.get()
  if (!db.settings.aiAccess) return null
  return db
}

function aiDisabled(): Record<string, unknown> {
  return errorResult(
    'SideNote AI access is off. Ask the user to open SideNote → Settings → “Allow the AI agent to read and write notes”, then retry.',
  )
}

function plainPreview(note: Note): string {
  return note.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** Minimal structural validation: the server only ever stores what the panel or these tools wrote. */
function normalize(raw: unknown): Database | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Partial<Database>
  if (!Array.isArray(input.notes) || !Array.isArray(input.categories)) return null
  const base = createDefaultDatabase('en')
  const categories = input.categories.filter(
    (entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string',
  )
  if (!categories.length) categories.push(...base.categories)
  const notes = input.notes
    .filter((entry) => entry && typeof entry.id === 'string')
    .map((entry) => ({
      ...entry,
      title: typeof entry.title === 'string' ? entry.title : '',
      body: typeof entry.body === 'string' ? entry.body : '',
      categoryId: typeof entry.categoryId === 'string' ? entry.categoryId : categories[0]!.id,
      tagIds: Array.isArray(entry.tagIds) ? entry.tagIds.filter((id) => typeof id === 'string') : [],
      pinned: entry.pinned === true,
      project: typeof entry.project === 'string' ? entry.project : null,
      order: typeof entry.order === 'number' ? entry.order : 0,
      createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
      deletedAt: typeof entry.deletedAt === 'number' ? entry.deletedAt : null,
      rev: typeof entry.rev === 'number' ? entry.rev : 0,
    }))
  return {
    version: DATA_VERSION,
    notes,
    categories,
    tags: Array.isArray(input.tags) ? input.tags.filter((tag) => tag && typeof tag.id === 'string') : [],
    settings: { ...base.settings, ...(input.settings && typeof input.settings === 'object' ? input.settings : {}) },
  } as Database
}

interface ServerTask {
  id: string
  noteId: string
  noteTitle: string
  text: string
  checked: boolean
  dueRaw: string | null
  priority: 'low' | 'medium' | 'high' | null
  depth: number
}

interface TaskPatch {
  checked?: boolean
  due?: string | null
  priority?: 'low' | 'medium' | 'high' | null
  text?: string
}

function attr(attrs: string, name: string): string | null {
  const match = new RegExp(`${name}="([^"]*)"`).exec(attrs)
  return match ? match[1]! : null
}

function listTasks(db: Database, filter: string): ServerTask[] {
  const today = new Date()
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const tasks: ServerTask[] = []
  for (const note of db.notes) {
    if (note.deletedAt) continue
    const pattern = /<li\b([^>]*)>([\s\S]*?)<\/li>/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(note.body))) {
      const attrs = match[1] ?? ''
      const id = attr(attrs, 'data-task-id')
      if (!id) continue
      const dueRaw = attr(attrs, 'data-due')
      const priorityRaw = attr(attrs, 'data-priority')
      const checked = attr(attrs, 'data-checked') === 'true'
      const depth = Number(attr(attrs, 'data-depth') ?? '0')
      tasks.push({
        id,
        noteId: note.id,
        noteTitle: note.title || notePreview(note.body, 60) || '',
        text: plainText(match[2] ?? ''),
        checked,
        dueRaw: dueRaw || null,
        priority: priorityRaw === 'low' || priorityRaw === 'medium' || priorityRaw === 'high' ? priorityRaw : null,
        depth: Number.isFinite(depth) ? depth : 0,
      })
    }
  }
  return tasks.filter((task) => {
    if (filter === 'open') return !task.checked
    if (filter === 'done') return task.checked
    if (filter === 'today') return !task.checked && task.dueRaw === iso
    if (filter === 'overdue') return !task.checked && Boolean(task.dueRaw) && task.dueRaw! < iso
    return true
  })
}

/** markdownToHtml emits checklist items with an empty data-task-id; give them stable ids. */
function assignTaskIds(html: string): string {
  return html.replace(/<li([^>]*data-checked="(?:true|false)"[^>]*data-task-id=")"/g, (_match, prefix: string) => `<li${prefix}${uid('t_')}"`)
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function updateTaskHtml(body: string, taskId: string, patch: TaskPatch): string | null {
  const safe = taskId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`<li\\b([^>]*data-task-id="${safe}"[^>]*)>([\\s\\S]*?)<\\/li>`)
  const match = pattern.exec(body)
  if (!match) return null
  const attrs = match[1] ?? ''
  const inner = match[2] ?? ''
  const replacement = (name: string, value: string, current: string): string => {
    const existing = new RegExp(`${name}="[^"]*"`)
    if (existing.test(current)) return current.replace(existing, `${name}="${value}"`)
    return `${current} ${name}="${value}"`
  }
  let nextAttrs = attrs
  if (patch.checked !== undefined) nextAttrs = replacement('data-checked', String(patch.checked), nextAttrs)
  if (patch.due !== undefined) nextAttrs = replacement('data-due', patch.due ?? '', nextAttrs)
  if (patch.priority !== undefined) nextAttrs = replacement('data-priority', patch.priority ?? '', nextAttrs)
  const nextInner = patch.text !== undefined ? escapeHtml(patch.text) : inner
  return body.replace(match[0], `<li${nextAttrs}>${nextInner}</li>`)
}

function noteSummary(note: Note, db: Database): Record<string, unknown> {
  const category = db.categories.find((entry) => entry.id === note.categoryId)
  const tags = note.tagIds.map((id) => db.tags.find((tag) => tag.id === id)?.name).filter(Boolean)
  return {
    id: note.id,
    title: note.title,
    category: category?.name ?? note.categoryId,
    tags,
    project: note.project,
    pinned: note.pinned,
    updatedAt: note.updatedAt,
    preview: plainPreview(note),
    trashed: Boolean(note.deletedAt),
  }
}

function categoryId(db: Database, wanted?: string): string | undefined {
  if (!wanted) return undefined
  const match = db.categories.find((entry) => entry.id === wanted || entry.name.toLowerCase() === wanted.toLowerCase())
  return match?.id
}

/* ------------------------------------------------------------------ */
/* Tool dispatch                                                       */
/* ------------------------------------------------------------------ */

async function callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (name === 'sidenote_ui_load') {
    assertToken(args)
    const db = await store.get()
    return toolResult({ database: db, revision: store.getRevision(), token: TOKEN })
  }

  if (name === 'sidenote_ui_save') {
    assertToken(args)
    const db = normalize(args.database)
    if (!db) return errorResult('SideNote: the panel sent an invalid database payload')
    await store.replace(db)
    return toolResult({ ok: true, revision: store.getRevision(), aiAccess: db.settings.aiAccess })
  }

  if (name === 'sidenote_open') {
    return {
      content: [{ type: 'text', text: 'SideNote is open in the panel.' }],
      _meta: { ui: { resourceUri: UI_URI } },
    }
  }

  if (name === 'sidenote_list_notes') {
    const db = await requireAi()
    if (!db) return aiDisabled()
    const category = categoryId(db, typeof args.category === 'string' ? args.category : undefined)
    const project = typeof args.project === 'string' ? args.project : undefined
    const includeTrash = args.includeTrash === true
    const query = typeof args.query === 'string' ? args.query : ''
    let notes = db.notes.filter((note) => (includeTrash ? true : !note.deletedAt))
    if (category) notes = notes.filter((note) => note.categoryId === category)
    if (project) notes = notes.filter((note) => note.project === project)
    if (query) {
      const needle = query.toLowerCase()
      notes = notes.filter((note) => `${note.title} ${plainText(note.body)}`.toLowerCase().includes(needle))
    }
    notes.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    return toolResult({ notes: notes.map((note) => noteSummary(note, db)), revision: store.getRevision() })
  }

  if (name === 'sidenote_read_note') {
    const db = await requireAi()
    if (!db) return aiDisabled()
    const note = db.notes.find((entry) => entry.id === args.id)
    if (!note) return errorResult(`SideNote: note ${String(args.id)} not found`)
    return toolResult({ ...noteSummary(note, db), body: note.body, markdownHint: 'body is HTML; convert to Markdown for reading' })
  }

  if (name === 'sidenote_create_note') {
    const db = await requireAi()
    if (!db) return aiDisabled()
    const category = categoryId(db, typeof args.category === 'string' ? args.category : undefined)
    let created: Note | null = null
    await store.update((current) => {
      created = createNote({
        title: typeof args.title === 'string' ? args.title : '',
        body: typeof args.body === 'string' ? assignTaskIds(markdownToHtml(args.body)) : '',
        categoryId: category ?? current.settings.defaultCategoryId,
        project: typeof args.project === 'string' ? args.project : null,
      })
      current.notes.unshift(created)
    })
    return toolResult(created ? noteSummary(created, db) : { ok: false })
  }

  if (name === 'sidenote_update_note') {
    const db = await requireAi()
    if (!db) return aiDisabled()
    const note = db.notes.find((entry) => entry.id === args.id)
    if (!note) return errorResult(`SideNote: note ${String(args.id)} not found`)
    let updated: Note | null = null
    await store.update((current) => {
      const target = current.notes.find((entry) => entry.id === args.id)
      if (!target) return
      if (typeof args.title === 'string') target.title = args.title
      if (typeof args.body === 'string') target.body = assignTaskIds(markdownToHtml(args.body))
      if (typeof args.category === 'string') target.categoryId = categoryId(current, args.category) ?? target.categoryId
      if (typeof args.project === 'string' || args.project === null) target.project = args.project as string | null
      if (typeof args.pinned === 'boolean') target.pinned = args.pinned
      target.updatedAt = Date.now()
      updated = target
    })
    if (!updated) return errorResult('SideNote: the note disappeared before it could be updated')
    return toolResult(noteSummary(updated, db))
  }

  if (name === 'sidenote_list_tasks') {
    const db = await requireAi()
    if (!db) return aiDisabled()
    const filter = typeof args.filter === 'string' ? args.filter : 'all'
    const tasks = listTasks(db, filter)
    return toolResult({ tasks })
  }

  if (name === 'sidenote_update_task') {
    const db = await requireAi()
    if (!db) return aiDisabled()
    let task: ServerTask | null = null
    await store.update((current) => {
      const note = current.notes.find((entry) => entry.id === args.noteId)
      if (!note) return
      const patch: TaskPatch = {}
      if (typeof args.checked === 'boolean') patch.checked = args.checked
      if (typeof args.due === 'string' || args.due === null) patch.due = args.due as string | null
      if (args.priority === 'low' || args.priority === 'medium' || args.priority === 'high' || args.priority === null) patch.priority = args.priority
      if (typeof args.text === 'string') patch.text = args.text
      const result = updateTaskHtml(note.body, String(args.taskId), patch)
      if (!result) return
      note.body = result
      note.updatedAt = Date.now()
      task = listTasks(current, 'all').find((entry) => entry.id === String(args.taskId) && entry.noteId === note.id) ?? null
    })
    if (!task) return errorResult('SideNote: task not found')
    return toolResult({ task })
  }

  throw new Error(`Unknown tool: ${name}`)
}

/* ------------------------------------------------------------------ */
/* MCP plumbing                                                        */
/* ------------------------------------------------------------------ */

function toolWire(definition: ToolDefinition, db: Database | null): Record<string, unknown> {
  const enabled = !definition.gated || db?.settings.aiAccess === true
  const wire: Record<string, unknown> = {
    name: definition.name,
    title: definition.title,
    description: enabled ? definition.description : `${definition.description} (currently disabled: AI access is off)`,
    inputSchema: definition.inputSchema,
    _meta: { ui: { visibility: definition.visibility } },
  }
  if (definition.name === 'sidenote_open') {
    wire._meta = { ui: { resourceUri: UI_URI, visibility: definition.visibility } }
  }
  if (definition.gated) wire.annotations = { readOnlyHint: false, openWorldHint: false }
  return wire
}

async function handle(message: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const id = message.id
  const method = message.method
  const params = (message.params as Record<string, unknown>) ?? {}
  if (typeof method !== 'string') return null
  const reply = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id, result })
  const failure = (code: number, text: string): Record<string, unknown> => ({ jsonrpc: '2.0', id, error: { code, message: text } })

  if (method === 'initialize') {
    return reply({
      protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
      serverInfo: { name: 'sidenote', version: SERVER_VERSION },
      instructions:
        'SideNote is a local notepad. Notes stay on this machine. Use sidenote_open to show the panel. AI tools are disabled until the user enables AI access in SideNote settings.',
    })
  }
  if (method.startsWith('notifications/')) return null
  if (method === 'ping') return reply({})
  if (method === 'tools/list') {
    const db = await store.get()
    return reply({ tools: tools.map((definition) => toolWire(definition, db)) })
  }
  if (method === 'tools/call') {
    const name = typeof params.name === 'string' ? params.name : ''
    const args = (params.arguments as Record<string, unknown>) ?? {}
    try {
      return reply(await callTool(name, args))
    } catch (error) {
      return reply({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true })
    }
  }
  if (method === 'resources/list') {
    return reply({
      resources: [
        { uri: UI_URI, name: 'SideNote', title: 'SideNote notepad', mimeType: 'text/html;profile=mcp-app' },
      ],
    })
  }
  if (method === 'resources/templates/list') return reply({ resourceTemplates: [] })
  if (method === 'resources/read') {
    if (params.uri !== UI_URI) return failure(-32602, 'Unknown resource')
    const html = (await readWidget()).replaceAll('%%SIDENOTE_TOKEN%%', TOKEN)
    return reply({ contents: [{ uri: UI_URI, mimeType: 'text/html;profile=mcp-app', text: html }] })
  }
  if (method === 'shutdown') return reply({})
  return failure(-32601, `Method not found: ${method}`)
}

let widgetHtml: string | null = null
async function readWidget(): Promise<string> {
  if (widgetHtml) return widgetHtml
  const candidates = [
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'panel.html'),
    path.join(process.cwd(), 'plugin', 'ui', 'panel.html'),
  ]
  for (const file of candidates) {
    try {
      widgetHtml = await fs.readFile(file, 'utf8')
      return widgetHtml
    } catch {
      /* next */
    }
  }
  return '<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;padding:24px">SideNote UI was not found next to the MCP server.</body>'
}

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

async function main(): Promise<void> {
  process.stdin.setEncoding('utf8')
  let buffer = ''
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
      if (!line) continue
      let message: Record<string, unknown>
      try {
        message = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      void handle(message)
        .then((result) => {
          if (result) send(result)
        })
        .catch((error: unknown) => {
          if (typeof message.id === 'number' || typeof message.id === 'string') {
            send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: String(error) } })
          }
        })
    }
  })
  process.stdin.on('end', () => process.exit(0))
  await store.init()
}

void main()
