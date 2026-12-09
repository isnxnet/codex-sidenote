import type { Category, Database, Note, Tag } from './model'
import { createDefaultDatabase, DATA_VERSION } from './model'
import { sanitizeHtml } from './html'
import { deepClone, now, tryParseJson, uid } from './util'

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export interface StorageAdapter {
  /** Raw JSON payload, or `null` when nothing was stored yet. */
  read(): Promise<string | null>
  write(payload: string): Promise<void>
  /** Optional last-known-good snapshot, used when the primary payload is corrupt. */
  readBackup?(): Promise<string | null>
  writeBackup?(payload: string): Promise<void>
  /** Called with unsalvageable raw payloads so the host can keep them around. */
  quarantine?(raw: string, reason: string): Promise<void> | void
}

export class MemoryStorageAdapter implements StorageAdapter {
  primary: string | null = null
  backup: string | null = null
  corrupted: string[] = []

  async read(): Promise<string | null> {
    return this.primary
  }

  async write(payload: string): Promise<void> {
    this.primary = payload
  }

  async readBackup(): Promise<string | null> {
    return this.backup
  }

  async writeBackup(payload: string): Promise<void> {
    this.backup = payload
  }

  quarantine(raw: string): void {
    this.corrupted.push(raw)
  }
}

const CATEGORY_COLORS = ['coral', 'amber', 'sage', 'sky', 'lilac', 'slate'] as const
type Color = (typeof CATEGORY_COLORS)[number]

function isColor(value: unknown): value is Color {
  return typeof value === 'string' && (CATEGORY_COLORS as readonly string[]).includes(value)
}

/**
 * Defensive normalization: any payload that reaches the store (disk, import,
 * AI tool) is validated field by field, and bodies are re-sanitized.
 */
export function normalizeDatabase(input: unknown): Database | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<Database> & { version?: unknown }
  const db = createDefaultDatabase()
  const version = typeof raw.version === 'number' && raw.version >= 1 ? raw.version : 1
  if (version > DATA_VERSION) {
    // Newer schema: accept what we understand, never downgrade the file.
  }

  if (Array.isArray(raw.categories)) {
    const seen = new Set<string>()
    const categories = raw.categories
      .filter((entry): entry is Category => !!entry && typeof entry === 'object')
      .map((entry, index) => ({
        id: typeof entry.id === 'string' && entry.id ? entry.id : uid('c_'),
        name: typeof entry.name === 'string' && entry.name.trim() ? entry.name : 'Quick Notes',
        color: isColor(entry.color) ? entry.color : 'amber',
        order: typeof entry.order === 'number' ? entry.order : index,
        builtin: entry.builtin === true,
      }))
      .filter((entry) => {
        if (seen.has(entry.id)) return false
        seen.add(entry.id)
        return true
      })
    if (categories.length) db.categories = categories
  }
  const categoryIds = new Set(db.categories.map((c) => c.id))
  const fallbackCategory = db.categories[0]?.id ?? 'quick-notes'

  if (Array.isArray(raw.tags)) {
    const seen = new Set<string>()
    db.tags = raw.tags
      .filter((entry): entry is Tag => !!entry && typeof entry === 'object')
      .map((entry) => ({
        id: typeof entry.id === 'string' && entry.id ? entry.id : uid('t_'),
        name: typeof entry.name === 'string' ? entry.name.trim() : '',
        color: isColor(entry.color) ? entry.color : 'sage',
      }))
      .filter((entry) => {
        if (!entry.name || seen.has(entry.id)) return false
        seen.add(entry.id)
        return true
      })
  }
  const tagIds = new Set(db.tags.map((tag) => tag.id))

  if (Array.isArray(raw.notes)) {
    const seen = new Set<string>()
    const notes: Note[] = []
    for (const entry of raw.notes) {
      if (!entry || typeof entry !== 'object') continue
      const note = entry as Partial<Note>
      if (typeof note.id !== 'string' || !note.id || seen.has(note.id)) continue
      seen.add(note.id)
      const createdAt = typeof note.createdAt === 'number' ? note.createdAt : now()
      notes.push({
        id: note.id,
        title: typeof note.title === 'string' ? note.title.slice(0, 500) : '',
        body: typeof note.body === 'string' ? sanitizeHtml(note.body) : '',
        categoryId: typeof note.categoryId === 'string' && categoryIds.has(note.categoryId) ? note.categoryId : fallbackCategory,
        tagIds: Array.isArray(note.tagIds) ? note.tagIds.filter((id) => typeof id === 'string' && tagIds.has(id)) : [],
        pinned: note.pinned === true,
        project: typeof note.project === 'string' && note.project.trim() ? note.project.trim() : null,
        order: typeof note.order === 'number' ? note.order : -createdAt,
        createdAt,
        updatedAt: typeof note.updatedAt === 'number' ? note.updatedAt : createdAt,
        deletedAt: typeof note.deletedAt === 'number' ? note.deletedAt : null,
        rev: typeof note.rev === 'number' ? note.rev : 1,
      })
    }
    db.notes = notes
  }

  const settings = (raw.settings ?? {}) as Partial<Database['settings']>
  db.settings = {
    language: settings.language === 'zh' ? 'zh' : 'en',
    showCompleted: settings.showCompleted !== false,
    defaultCategoryId:
      typeof settings.defaultCategoryId === 'string' && categoryIds.has(settings.defaultCategoryId)
        ? settings.defaultCategoryId
        : fallbackCategory,
    lastNoteId:
      typeof settings.lastNoteId === 'string' && db.notes.some((n) => n.id === settings.lastNoteId)
        ? settings.lastNoteId
        : null,
    aiAccess: settings.aiAccess === true,
  }

  db.version = DATA_VERSION
  return db
}

export function parseDatabase(payload: string | null): { db: Database | null; error?: string } {
  if (!payload) return { db: null }
  const parsed = tryParseJson(payload)
  if (!parsed) return { db: null, error: 'invalid-json' }
  const db = normalizeDatabase(parsed)
  if (!db) return { db: null, error: 'invalid-shape' }
  return { db }
}

export interface StoreOptions {
  adapter: StorageAdapter
  language?: 'en' | 'zh'
  /** Debounce window for automatic saves. */
  saveDelay?: number
  /** Minimum interval between backup snapshots. */
  backupInterval?: number
}

export type StoreListener = (db: Database) => void

/**
 * Single source of truth for notes, categories, tags and settings.
 * Framework-free on purpose: the DSH panel and the Codex widget share it.
 */
export class NoteStore {
  db: Database
  readonly adapter: StorageAdapter
  private readonly saveDelay: number
  private readonly backupInterval: number
  private readonly listeners = new Set<StoreListener>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pending = false
  private lastBackupAt = 0
  private lastSerialized: string | null = null
  private statusListeners = new Set<(status: SaveStatus, at: number) => void>()
  private status: SaveStatus = 'idle'
  private lastSavedAt = 0

  constructor(options: StoreOptions) {
    this.adapter = options.adapter
    this.saveDelay = options.saveDelay ?? 350
    this.backupInterval = options.backupInterval ?? 60_000
    this.db = createDefaultDatabase(options.language ?? 'en')
  }

  async load(): Promise<{ recovered: boolean; corrupt: boolean }> {
    const primary = await this.adapter.read()
    const parsed = parseDatabase(primary)
    if (parsed.db) {
      this.db = parsed.db
      this.lastSerialized = primary ?? null
      this.lastBackupAt = now()
      this.setStatus('saved', this.db.notes.reduce((max, note) => Math.max(max, note.updatedAt), 0))
      return { recovered: false, corrupt: false }
    }

    if (primary && parsed.error) {
      await this.adapter.quarantine?.(primary, parsed.error)
      const backup = (await this.adapter.readBackup?.()) ?? null
      const fromBackup = parseDatabase(backup)
      if (fromBackup.db) {
        this.db = fromBackup.db
        this.emit()
        void this.saveNow()
        return { recovered: true, corrupt: true }
      }
      return { recovered: false, corrupt: true }
    }
    return { recovered: false, corrupt: false }
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onStatus(listener: (status: SaveStatus, at: number) => void): () => void {
    this.statusListeners.add(listener)
    listener(this.status, this.lastSavedAt)
    return () => this.statusListeners.delete(listener)
  }

  getStatus(): { status: SaveStatus; at: number } {
    return { status: this.status, at: this.lastSavedAt }
  }

  private emit(): void {
    const snapshot = this.db
    for (const listener of this.listeners) listener(snapshot)
  }

  private setStatus(status: SaveStatus, at = this.lastSavedAt): void {
    this.status = status
    if (status === 'saved') this.lastSavedAt = at
    for (const listener of this.statusListeners) listener(status, this.lastSavedAt)
  }

  /** Applies a mutation, notifies listeners and schedules an autosave. */
  mutate(fn: (db: Database) => void): void {
    fn(this.db)
    this.db.version = DATA_VERSION
    this.emit()
    this.scheduleSave()
  }

  private scheduleSave(): void {
    this.pending = true
    this.setStatus('saving')
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.saveNow()
    }, this.saveDelay)
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (this.pending) await this.saveNow()
  }

  async saveNow(): Promise<void> {
    if (!this.pending && this.lastSerialized) {
      this.setStatus('saved')
      return
    }
    const payload = JSON.stringify(this.db)
    if (payload === this.lastSerialized) {
      this.pending = false
      this.setStatus('saved', now())
      return
    }
    try {
      if (this.adapter.writeBackup && (now() - this.lastBackupAt > this.backupInterval || !this.lastSerialized)) {
        await this.adapter.writeBackup(payload)
        this.lastBackupAt = now()
      }
      await this.adapter.write(payload)
      this.lastSerialized = payload
      this.pending = false
      this.setStatus('saved', now())
    } catch {
      this.setStatus('error')
    }
  }

  snapshot(): Database {
    return deepClone(this.db)
  }

  // ---------------------------------------------------------------- notes ---

  getNote(id: string): Note | undefined {
    return this.db.notes.find((note) => note.id === id)
  }

  createNote(partial: Partial<Note> = {}): Note {
    const base = createNoteBase()
    const note: Note = {
      ...base,
      categoryId: this.db.settings.defaultCategoryId,
      order: -(now() + Math.random()),
      ...partial,
      id: partial.id ?? base.id,
    }
    this.mutate((db) => {
      db.notes.push(note)
      db.settings.lastNoteId = note.id
    })
    return note
  }

  updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body' | 'categoryId' | 'tagIds' | 'pinned' | 'project' | 'order'>>): Note | undefined {
    let updated: Note | undefined
    this.mutate((db) => {
      const note = db.notes.find((entry) => entry.id === id)
      if (!note) return
      const before = JSON.stringify(note)
      Object.assign(note, patch)
      if (typeof patch.body === 'string') note.body = sanitizeHtml(patch.body)
      note.updatedAt = now()
      note.rev += 1
      if (JSON.stringify(note) !== before) updated = note
    })
    return updated ?? this.getNote(id)
  }

  touchNote(id: string): void {
    this.mutate((db) => {
      const note = db.notes.find((entry) => entry.id === id)
      if (!note) return
      note.updatedAt = now()
      note.rev += 1
    })
  }

  setLastNote(id: string | null): void {
    this.mutate((db) => {
      db.settings.lastNoteId = id
    })
  }

  togglePin(id: string): void {
    this.mutate((db) => {
      const note = db.notes.find((entry) => entry.id === id)
      if (note) {
        note.pinned = !note.pinned
        note.updatedAt = now()
      }
    })
  }

  trashNote(id: string): void {
    this.mutate((db) => {
      const note = db.notes.find((entry) => entry.id === id)
      if (note) {
        note.deletedAt = now()
        if (db.settings.lastNoteId === id) db.settings.lastNoteId = null
      }
    })
  }

  restoreNote(id: string): void {
    this.mutate((db) => {
      const note = db.notes.find((entry) => entry.id === id)
      if (note) note.deletedAt = null
    })
  }

  deleteForever(id: string): void {
    this.mutate((db) => {
      db.notes = db.notes.filter((note) => note.id !== id)
      if (db.settings.lastNoteId === id) db.settings.lastNoteId = null
    })
  }

  emptyTrash(): number {
    let count = 0
    this.mutate((db) => {
      const keep = db.notes.filter((note) => note.deletedAt === null)
      count = db.notes.length - keep.length
      db.notes = keep
    })
    return count
  }

  duplicateNote(id: string): Note | undefined {
    const note = this.getNote(id)
    if (!note) return undefined
    return this.createNote({
      title: note.title ? `${note.title} (copy)` : '',
      body: note.body,
      categoryId: note.categoryId,
      tagIds: [...note.tagIds],
      pinned: false,
      project: note.project,
      order: -(now() + Math.random()),
    })
  }

  moveNote(id: string, categoryId: string): void {
    this.updateNote(id, { categoryId })
  }

  reorderNotes(orderedIds: string[]): void {
    this.mutate((db) => {
      const base = -now()
      orderedIds.forEach((id, index) => {
        const note = db.notes.find((entry) => entry.id === id)
        if (note) note.order = base + index
      })
    })
  }

  // ----------------------------------------------------------- categories ---

  addCategory(name: string, color: Color): string {
    const id = uid('c_')
    this.mutate((db) => {
      db.categories.push({
        id,
        name: name.trim() || 'New category',
        color,
        order: db.categories.length,
      })
    })
    return id
  }

  renameCategory(id: string, name: string): void {
    this.mutate((db) => {
      const category = db.categories.find((entry) => entry.id === id)
      if (category) category.name = name.trim() || category.name
    })
  }

  recolorCategory(id: string, color: Color): void {
    this.mutate((db) => {
      const category = db.categories.find((entry) => entry.id === id)
      if (category) category.color = color
    })
  }

  deleteCategory(id: string, fallbackId = 'quick-notes'): void {
    this.mutate((db) => {
      const fallback = db.categories.find((entry) => entry.id === fallbackId && entry.id !== id) ?? db.categories.find((entry) => entry.id !== id)
      if (!fallback) return
      db.categories = db.categories.filter((entry) => entry.id !== id)
      for (const note of db.notes) {
        if (note.categoryId === id) note.categoryId = fallback.id
      }
      if (db.settings.defaultCategoryId === id) db.settings.defaultCategoryId = fallback.id
    })
  }

  // ----------------------------------------------------------------- tags ---

  addTag(name: string, color: Color): TagLike {
    const tag = { id: uid('t_'), name: name.trim(), color }
    this.mutate((db) => {
      const existing = db.tags.find((entry) => entry.name.toLowerCase() === tag.name.toLowerCase())
      if (!existing && tag.name) db.tags.push(tag)
    })
    return this.db.tags.find((entry) => entry.name.toLowerCase() === tag.name.toLowerCase()) ?? tag
  }

  deleteTag(id: string): void {
    this.mutate((db) => {
      db.tags = db.tags.filter((tag) => tag.id !== id)
      for (const note of db.notes) note.tagIds = note.tagIds.filter((tagId) => tagId !== id)
    })
  }

  // ------------------------------------------------------------- settings ---

  patchSettings(patch: Partial<Database['settings']>): void {
    this.mutate((db) => {
      Object.assign(db.settings, patch)
    })
  }

  replaceDatabase(next: Database): void {
    this.db = next
    this.emit()
    this.pending = true
    void this.saveNow()
  }
}

interface TagLike {
  id: string
  name: string
  color: Color
}

function createNoteBase(): Note {
  const stamp = now()
  return {
    id: uid('n_'),
    title: '',
    body: '',
    categoryId: 'quick-notes',
    tagIds: [],
    pinned: false,
    project: null,
    order: -stamp,
    createdAt: stamp,
    updatedAt: stamp,
    deletedAt: null,
    rev: 1,
  }
}

/** Local-storage adapter used by the DSH panel. */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly primaryKey: string
  private readonly backupKey: string

  constructor(namespace = 'sidenote.v1') {
    this.primaryKey = `${namespace}.db`
    this.backupKey = `${namespace}.backup`
  }

  async read(): Promise<string | null> {
    return localStorage.getItem(this.primaryKey)
  }

  async write(payload: string): Promise<void> {
    try {
      localStorage.setItem(this.primaryKey, payload)
    } catch (error) {
      // Quota errors must surface, not silently drop notes.
      throw error
    }
  }

  async readBackup(): Promise<string | null> {
    return localStorage.getItem(this.backupKey)
  }

  async writeBackup(payload: string): Promise<void> {
    try {
      localStorage.setItem(this.backupKey, payload)
    } catch {
      /* backups are best effort */
    }
  }

  async quarantine(raw: string, reason: string): Promise<void> {
    try {
      localStorage.setItem(`sidenote.v1.corrupt.${now()}`, JSON.stringify({ reason, raw }))
    } catch {
      /* ignore */
    }
  }
}
