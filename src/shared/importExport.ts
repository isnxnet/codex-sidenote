import type { Category, Database, Note, Tag } from './model'
import { APP_VERSION, DATA_VERSION, notePreview } from './model'
import { htmlToMarkdown, htmlToPlainText, markdownToHtml, textToHtml } from './html'
import { createNote } from './model'
import { fromDateInput, now, tryParseJson, uid } from './util'

export interface ExportBundle {
  app: 'sidenote'
  schema: number
  version: string
  exportedAt: string
  notes: Note[]
  categories: Category[]
  tags: Tag[]
}

export function exportBundle(db: Database, includeTrash = false): ExportBundle {
  return {
    app: 'sidenote',
    schema: DATA_VERSION,
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    notes: db.notes.filter((note) => includeTrash || note.deletedAt === null).map((note) => ({ ...note })),
    categories: db.categories.map((category) => ({ ...category })),
    tags: db.tags.map((tag) => ({ ...tag })),
  }
}

export function exportJson(db: Database): string {
  return `${JSON.stringify(exportBundle(db), null, 2)}\n`
}

export function exportNoteJson(note: Note): string {
  return `${JSON.stringify({ note }, null, 2)}\n`
}

function categoryLabel(db: Database, id: string, t: (key: string) => string): string {
  const category = db.categories.find((entry) => entry.id === id)
  if (!category) return id
  return category.name.startsWith('category.') ? t(category.name) : category.name
}

export function noteToMarkdown(note: Note, db: Database, t: (key: string) => string): string {
  const meta: string[] = []
  if (note.pinned) meta.push('pinned')
  if (note.project) meta.push(`project: ${note.project}`)
  meta.push(`category: ${categoryLabel(db, note.categoryId, t)}`)
  if (note.tagIds.length) {
    const names = note.tagIds
      .map((id) => db.tags.find((tag) => tag.id === id)?.name)
      .filter((name): name is string => !!name)
    if (names.length) meta.push(`tags: ${names.join(', ')}`)
  }
  const title = note.title || t('notes.untitled')
  const body = htmlToMarkdown(note.body).trim()
  return `${title}\n\n<!-- sidenote: ${meta.join(' · ')} -->\n\n${body}\n`
}

export function exportMarkdown(db: Database, t: (key: string) => string): string {
  const notes = db.notes.filter((note) => note.deletedAt === null)
  const ordered = [...notes].sort((a, b) => a.createdAt - b.createdAt)
  const parts = ordered.map((note) => noteToMarkdown(note, db, t))
  const header = `# ${t('app.name')} export\n\n_${new Date().toISOString()}_\n\n`
  return header + parts.join('\n---\n\n')
}

export interface ImportResult {
  notes: Note[]
  categories: Category[]
  tags: Tag[]
  warnings: string[]
}

function coerceNote(raw: Record<string, unknown>, fallbackCategory: string): Note | null {
  if (typeof raw !== 'object') return null
  const title = typeof raw.title === 'string' ? raw.title : ''
  const bodySource = typeof raw.body === 'string' ? raw.body : ''
  const body = /^\s*</.test(bodySource) ? bodySource : textToHtml(bodySource)
  if (!title.trim() && !notePreview(body, 10)) return null
  const note = createNote({
    id: typeof raw.id === 'string' && raw.id ? raw.id : undefined,
    title,
    body,
    categoryId: typeof raw.categoryId === 'string' ? raw.categoryId : fallbackCategory,
    pinned: raw.pinned === true,
    project: typeof raw.project === 'string' ? raw.project : null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now(),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now(),
    deletedAt: null,
  })
  if (Array.isArray(raw.tagIds)) note.tagIds = raw.tagIds.filter((id): id is string => typeof id === 'string')
  return note
}

function importSideNoteJson(value: unknown, fallbackCategory: string, warnings: string[]): ImportResult | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const isBundle = record.app === 'sidenote' || Array.isArray(record.notes)
  if (!isBundle) return null
  const notesRaw = Array.isArray(record.notes) ? record.notes : []
  const categories: Category[] = []
  if (Array.isArray(record.categories)) {
    for (const raw of record.categories) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as Record<string, unknown>
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string') continue
      categories.push({
        id: entry.id,
        name: entry.name,
        color: (['coral', 'amber', 'sage', 'sky', 'lilac', 'slate'] as const).includes(entry.color as never)
          ? (entry.color as Category['color'])
          : 'slate',
        order: typeof entry.order === 'number' ? entry.order : categories.length,
        builtin: entry.builtin === true,
      })
    }
  }
  const tags: Tag[] = []
  if (Array.isArray(record.tags)) {
    for (const raw of record.tags) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as Record<string, unknown>
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || !entry.name) continue
      tags.push({
        id: entry.id,
        name: entry.name,
        color: (['coral', 'amber', 'sage', 'sky', 'lilac', 'slate'] as const).includes(entry.color as never)
          ? (entry.color as Tag['color'])
          : 'sage',
      })
    }
  }
  const notes: Note[] = []
  notesRaw.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return
    const entry = raw as Record<string, unknown>
    const note = coerceNote(entry, fallbackCategory)
    if (!note) {
      warnings.push(`skipped note #${index + 1}`)
      return
    }
    // Ensure note ids remain unique inside the import.
    if (notes.some((existing) => existing.id === note.id)) note.id = uid('n_')
    notes.push(note)
  })
  return { notes, categories, tags, warnings }
}

function splitFrontMatter(text: string): { title: string; body: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let title = ''
  let start = 0
  // A leading YAML block may carry the note title (`title: ...`).
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
    if (end > 0 && end <= 40) {
      for (const line of lines.slice(1, end)) {
        const match = /^title:\s*(.+)$/i.exec(line.trim())
        if (match) title = match[1]!.trim().replace(/^["']|["']$/g, '')
      }
      start = end + 1
    }
  }
  // Otherwise prefer the first ATX heading as the title.
  if (!title) {
    for (let i = start; i < Math.min(lines.length, start + 8); i += 1) {
      const match = /^#\s+(.+)$/.exec(lines[i] ?? '')
      if (match) {
        title = match[1]!.trim()
        start = i + 1
        break
      }
    }
  }
  return { title, body: lines.slice(start).join('\n').trim() }
}

export function importText(text: string, filename = ''): ImportResult {
  const warnings: string[] = []
  const fallbackCategory = 'quick-notes'
  const trimmed = text.trim()
  if (!trimmed) return { notes: [], categories: [], tags: [], warnings: ['empty file'] }

  const looksJson = filename.toLowerCase().endsWith('.json') || /^[[{]/.test(trimmed)
  if (looksJson) {
    const parsed = tryParseJson(trimmed)
    const bundle = importSideNoteJson(parsed, fallbackCategory, warnings)
    if (bundle) return bundle

    if (Array.isArray(parsed)) {
      const notes: Note[] = []
      for (const raw of parsed) {
        if (!raw || typeof raw !== 'object') continue
        const note = coerceNote(raw as Record<string, unknown>, fallbackCategory)
        if (note) notes.push(note)
      }
      return { notes, categories: [], tags: [], warnings }
    }

    // A single exported note: { note: {...} }
    if (parsed && typeof parsed === 'object' && 'note' in parsed) {
      const note = coerceNote((parsed as { note: Record<string, unknown> }).note, fallbackCategory)
      return { notes: note ? [note] : [], categories: [], tags: [], warnings }
    }
    warnings.push('unrecognized JSON shape')
    return { notes: [], categories: [], tags: [], warnings }
  }

  const isMarkdown = /\.(md|markdown|txt)$/i.test(filename) || /(^|\n)#{1,3}\s/.test(trimmed) || /^[-*]\s/.test(trimmed)
  const { title, body } = splitFrontMatter(trimmed)
  const noteTitle = title || filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim()
  const note = createNote({
    title: noteTitle,
    body: isMarkdown ? markdownToHtml(body) : textToHtml(body),
    categoryId: fallbackCategory,
  })
  return { notes: [note], categories: [], tags: [], warnings }
}

/** Merge imported notes without clobbering existing ids. */
export function mergeImport(db: Database, result: ImportResult): { notes: Note[]; categories: Category[]; tags: Tag[] } {
  const categoryIds = new Set(db.categories.map((category) => category.id))
  const addedCategories: Category[] = []
  for (const category of result.categories) {
    if (!categoryIds.has(category.id)) {
      categoryIds.add(category.id)
      db.categories.push(category)
      addedCategories.push(category)
    }
  }
  const tagIds = new Set(db.tags.map((tag) => tag.id))
  const addedTags: Tag[] = []
  for (const tag of result.tags) {
    if (!tagIds.has(tag.id)) {
      tagIds.add(tag.id)
      db.tags.push(tag)
      addedTags.push(tag)
    }
  }
  const existing = new Set(db.notes.map((note) => note.id))
  const added: Note[] = []
  for (const note of result.notes) {
    if (existing.has(note.id)) note.id = uid('n_')
    existing.add(note.id)
    if (!categoryIds.has(note.categoryId)) note.categoryId = db.categories[0]?.id ?? 'quick-notes'
    note.tagIds = note.tagIds.filter((id) => tagIds.has(id))
    db.notes.push(note)
    added.push(note)
  }
  return { notes: added, categories: addedCategories, tags: addedTags }
}

/** Prompt-shaped text for "Copy as prompt" and "Send to AI". */
export function noteAsPrompt(note: Note, bodyText = ''): string {
  const title = note.title.trim() || 'Untitled note'
  const content = bodyText || htmlToPlainText(note.body)
  return `${title}\n\n${content}\n`
}

export function dueLabel(raw: string | null, locale: 'en' | 'zh'): string {
  const stamp = fromDateInput(raw)
  if (!stamp) return ''
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(stamp)
}
