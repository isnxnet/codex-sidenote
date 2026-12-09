import { describe, expect, it } from 'vitest'
import { createDefaultDatabase, createNote } from '../src/shared/model'
import {
  exportBundle,
  exportJson,
  exportMarkdown,
  exportNoteJson,
  importText,
  mergeImport,
  noteAsPrompt,
  noteToMarkdown,
} from '../src/shared/importExport'
import { createTranslator } from '../src/shared/i18n'
import { NoteStore, MemoryStorageAdapter } from '../src/shared/storage'

const t = createTranslator('en')

describe('import/export', () => {
  it('exports a versioned bundle and reimports it without loss', () => {
    const db = createDefaultDatabase('en')
    db.notes.push(createNote({ title: 'Round trip', body: '<p>hello <strong>world</strong></p>', project: 'demo' }))
    const bundle = exportBundle(db)
    expect(bundle).toMatchObject({ app: 'sidenote', schema: 1, version: expect.any(String) })
    expect(bundle.notes).toHaveLength(1)

    const imported = importText(exportJson(db), 'sidenote.json')
    expect(imported.notes).toHaveLength(1)
    expect(imported.notes[0]!.title).toBe('Round trip')
    expect(imported.notes[0]!.project).toBe('demo')
    expect(imported.categories.length).toBe(6)
  })

  it('includes trash only when requested', () => {
    const db = createDefaultDatabase('en')
    const note = createNote({ title: 'Trashed' })
    note.deletedAt = Date.now()
    db.notes.push(note)
    expect(exportBundle(db).notes).toHaveLength(0)
    expect(exportBundle(db, true).notes).toHaveLength(1)
  })

  it('exports markdown with metadata comments and a title', () => {
    const db = createDefaultDatabase('en')
    db.notes.push(createNote({ title: 'Doc', body: '<h2>Part</h2><p>text</p>' }))
    const md = exportMarkdown(db, t)
    expect(md).toContain('# SideNote export')
    expect(md).toContain('Doc')
    expect(md).toContain('<!-- sidenote: category: Quick Notes -->')
    expect(md).toContain('## Part')
  })

  it('renders a single note as markdown and prompt', () => {
    const db = createDefaultDatabase('en')
    const note = createNote({ title: 'Prompt', body: '<p>line one</p><ul><li>item</li></ul>' })
    expect(noteToMarkdown(note, db, t)).toContain('- item')
    const prompt = noteAsPrompt(note)
    expect(prompt).toContain('Prompt')
    expect(prompt).toContain('- item')
  })

  it('imports markdown files with front matter', () => {
    const result = importText('---\ntitle: My Doc\n---\n# Heading\n\n- one\n- two\n', 'note.md')
    expect(result.notes).toHaveLength(1)
    expect(result.notes[0]!.title).toBe('My Doc')
    expect(result.notes[0]!.body).toContain('<h1>')
    expect(result.notes[0]!.body).toContain('<li>')
  })

  it('imports plain text using the filename as title', () => {
    const result = importText('just some notes\nsecond line', 'team-sync.txt')
    expect(result.notes[0]!.title).toBe('team sync')
    expect(result.notes[0]!.body).toContain('second line')
  })

  it('imports a bare note object and rejects empty input', () => {
    expect(importText('').warnings).toContain('empty file')
    const note = createNote({ title: 'Single', body: '<p>x</p>' })
    const parsed = importText(exportNoteJson(note), 'single.json')
    expect(parsed.notes).toHaveLength(1)
    expect(parsed.notes[0]!.id).toBe(note.id)
  })

  it('creates fresh ids instead of overwriting on merge', () => {
    const db = createDefaultDatabase('en')
    const existing = createNote({ title: 'Existing' })
    db.notes.push(existing)
    const duplicate = { ...existing, title: 'Imported copy' }
    const merged = mergeImport(db, { notes: [duplicate], categories: [], tags: [], warnings: [] })
    expect(merged.notes).toHaveLength(1)
    expect(merged.notes[0]!.id).not.toBe(existing.id)
    expect(db.notes).toHaveLength(2)
  })

  it('round-trips through the store and preserves order', async () => {
    const adapter = new MemoryStorageAdapter()
    const store = new NoteStore({ adapter, saveDelay: 0 })
    await store.load()
    store.createNote({ title: 'One' })
    store.createNote({ title: 'Two' })
    await store.flush()
    const json = exportJson(store.db)
    const result = importText(json, 'backup.json')
    store.replaceDatabase(createDefaultDatabase('en'))
    mergeImport(store.db, result)
    expect(store.db.notes.map((note) => note.title)).toEqual(['One', 'Two'])
  })
})
