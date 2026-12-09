import { now, uid } from './util'

export const DATA_VERSION = 1
export const APP_VERSION = '1.3.1'

export const NOTE_COLORS = ['coral', 'amber', 'sage', 'sky', 'lilac', 'slate'] as const
export type PastelColor = (typeof NOTE_COLORS)[number]

export interface Note {
  id: string
  title: string
  /** Sanitized editor HTML. */
  body: string
  categoryId: string
  tagIds: string[]
  pinned: boolean
  project: string | null
  order: number
  createdAt: number
  updatedAt: number
  /** Present when the note sits in Trash. */
  deletedAt: number | null
  /** Bumped on restore/delete so older storage targets cannot clobber newer edits. */
  rev: number
}

export interface Category {
  id: string
  name: string
  color: PastelColor
  order: number
  builtin?: boolean
}

export interface Tag {
  id: string
  name: string
  color: PastelColor
}

export type Language = 'en' | 'zh'

export interface Settings {
  language: Language
  showCompleted: boolean
  defaultCategoryId: string
  lastNoteId: string | null
  aiAccess: boolean
}

export interface Database {
  version: number
  notes: Note[]
  categories: Category[]
  tags: Tag[]
  settings: Settings
}

export const BUILTIN_CATEGORIES: Array<{ id: string; key: string; color: PastelColor }> = [
  { id: 'quick-notes', key: 'category.quick', color: 'amber' },
  { id: 'todo', key: 'category.todo', color: 'sage' },
  { id: 'projects', key: 'category.projects', color: 'sky' },
  { id: 'ideas', key: 'category.ideas', color: 'lilac' },
  { id: 'bugs', key: 'category.bugs', color: 'coral' },
  { id: 'personal', key: 'category.personal', color: 'slate' },
]

export function builtinCategoryName(id: string, t: (key: string) => string): string {
  const entry = BUILTIN_CATEGORIES.find((item) => item.id === id)
  return entry ? t(entry.key) : id
}

export function createDefaultDatabase(language: Language = 'en'): Database {
  return {
    version: DATA_VERSION,
    notes: [],
    categories: BUILTIN_CATEGORIES.map((entry, index) => ({
      id: entry.id,
      name: entry.key,
      color: entry.color,
      order: index,
      builtin: true,
    })),
    tags: [],
    settings: {
      language,
      showCompleted: true,
      defaultCategoryId: 'quick-notes',
      lastNoteId: null,
      aiAccess: false,
    },
  }
}

export function createNote(partial: Partial<Note> = {}): Note {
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
    ...partial,
  }
}

export function notePreview(body: string, max = 120): string {
  const text = body
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/#{1,6}\s/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function wordCount(body: string): number {
  const text = notePreview(body, 100_000)
  if (!text) return 0
  // Count CJK characters individually and other scripts by whitespace runs.
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length
  const latin = text.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, ' ').trim()
  const words = latin ? latin.split(/\s+/).length : 0
  return cjk + words
}

export function isBuiltinCategory(category: Category): boolean {
  return BUILTIN_CATEGORIES.some((entry) => entry.id === category.id)
}
