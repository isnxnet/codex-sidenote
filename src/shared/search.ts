import type { Database, Note } from './model'
import { notePreview } from './model'

export interface SearchHit {
  note: Note
  score: number
  snippet: string
}

/**
 * Simple, predictable full-text search across note titles, bodies, tags and
 * projects. Case-insensitive, tolerant of extra whitespace, no index needed
 * for the sizes a notepad reaches.
 */
export function searchNotes(db: Database, query: string): SearchHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const terms = q.split(/\s+/).filter(Boolean)
  const categoryName = new Map(db.categories.map((category) => [category.id, category.name.toLowerCase()]))
  const tagName = new Map(db.tags.map((tag) => [tag.id, tag.name.toLowerCase()]))
  const hits: SearchHit[] = []

  for (const note of db.notes) {
    if (note.deletedAt !== null) continue
    const text = notePreview(note.body, 20_000).toLowerCase()
    const title = note.title.toLowerCase()
    const meta = [
      categoryName.get(note.categoryId) ?? '',
      note.project?.toLowerCase() ?? '',
      ...note.tagIds.map((id) => tagName.get(id) ?? ''),
    ].join(' ')

    let score = 0
    let matchedAll = true
    for (const term of terms) {
      const inTitle = title.includes(term)
      const inBody = text.includes(term)
      const inMeta = meta.includes(term)
      if (!inTitle && !inBody && !inMeta) {
        matchedAll = false
        break
      }
      if (inTitle) score += title === term ? 40 : 12
      if (inBody) score += 4
      if (inMeta) score += 2
    }
    if (!matchedAll) continue

    let snippet = notePreview(note.body, 160)
    const first = terms[0] ?? q
    const index = text.indexOf(first)
    if (index >= 0 && text.length > 60) {
      const start = Math.max(0, index - 40)
      snippet = `${start > 0 ? '…' : ''}${notePreview(note.body, 20_000).slice(start, start + 140).trim()}…`
    }
    if (!snippet && note.title) snippet = note.title
    hits.push({ note, score, snippet })
  }

  return hits.sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt)
}

/** Case-insensitive substring test used by list filtering and tests. */
export function matchesQuery(text: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystack = text.toLowerCase()
  return q.split(/\s+/).every((term) => haystack.includes(term))
}
