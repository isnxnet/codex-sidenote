import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorageAdapter, NoteStore } from '../src/shared/storage'
import { createDefaultDatabase } from '../src/shared/model'

const flushStore = async (store: NoteStore): Promise<void> => {
  await store.flush()
}

describe('NoteStore', () => {
  let adapter: MemoryStorageAdapter
  let store: NoteStore

  beforeEach(async () => {
    vi.useRealTimers()
    adapter = new MemoryStorageAdapter()
    store = new NoteStore({ adapter, saveDelay: 0 })
    await store.load()
  })

  it('persists notes across a reload', async () => {
    const note = store.createNote({ title: 'Persisted', body: '<p>hello</p>' })
    await flushStore(store)
    expect(adapter.primary).toContain('Persisted')

    const reloaded = new NoteStore({ adapter, saveDelay: 0 })
    await reloaded.load()
    expect(reloaded.getNote(note.id)?.title).toBe('Persisted')
    expect(reloaded.getNote(note.id)?.body).toBe('<p>hello</p>')
  })

  it('sanitizes note bodies on update', () => {
    const note = store.createNote({ title: 'Safe' })
    store.updateNote(note.id, { body: '<p>safe</p><script>alert(1)</script><img src=x onerror=alert(1)>' })
    const saved = store.getNote(note.id)!
    expect(saved.body).not.toContain('<script')
    expect(saved.body).not.toContain('onerror')
  })

  it('moves notes to trash, restores them, and empties the trash', () => {
    const note = store.createNote({ title: 'Trash me' })
    store.trashNote(note.id)
    expect(store.getNote(note.id)?.deletedAt).not.toBeNull()
    store.restoreNote(note.id)
    expect(store.getNote(note.id)?.deletedAt).toBeNull()
    store.trashNote(note.id)
    store.emptyTrash()
    expect(store.getNote(note.id)).toBeUndefined()
  })

  it('duplicates notes and reorders them', () => {
    const first = store.createNote({ title: 'One' })
    const second = store.createNote({ title: 'Two' })
    const copy = store.duplicateNote(first.id)!
    expect(copy.id).not.toBe(first.id)
    expect(copy.title).toContain('One')

    store.reorderNotes([second.id, first.id])
    expect(store.getNote(second.id)!.order).toBeLessThan(store.getNote(first.id)!.order)
  })

  it('deletes a category and moves its notes to the fallback', () => {
    store.addCategory('Mine', 'sky')
    const custom = store.db.categories.find((category) => category.name === 'Mine')!
    const note = store.createNote({ title: 'In custom', categoryId: custom.id })
    store.deleteCategory(custom.id, 'quick-notes')
    expect(store.getNote(note.id)?.categoryId).toBe('quick-notes')
    expect(store.db.categories.some((category) => category.id === custom.id)).toBe(false)
  })

  it('deduplicates tags by name', () => {
    const a = store.addTag('urgent', 'coral')
    const b = store.addTag('urgent', 'sage')
    expect(b.id).toBe(a.id)
    expect(store.db.tags).toHaveLength(1)
  })

  it('recovers from a corrupt payload using the backup', async () => {
    const note = store.createNote({ title: 'Backup me' })
    await store.flush()
    store.createNote({ title: 'Second write' })
    await store.flush()
    expect(adapter.backup).toBeTruthy()

    adapter.primary = '{"broken":'
    const recovered = new NoteStore({ adapter, saveDelay: 0 })
    const result = await recovered.load()
    expect(result.corrupt || result.recovered).toBe(true)
    expect(recovered.db.notes.some((entry) => entry.title === 'Backup me')).toBe(true)
    expect(note.title).toBe('Backup me')
    expect(adapter.corrupted.length).toBeGreaterThan(0)
  })

  it('notifies listeners and reports save status', async () => {
    const listener = vi.fn()
    const statuses: string[] = []
    store.subscribe(listener)
    store.onStatus((status) => statuses.push(status))
    store.createNote({ title: 'Notify' })
    expect(listener).toHaveBeenCalled()
    await store.flush()
    expect(statuses).toContain('saved')
  })

  it('keeps settings changes', async () => {
    store.patchSettings({ language: 'zh', showCompleted: false, aiAccess: true })
    await store.flush()
    const reloaded = new NoteStore({ adapter, saveDelay: 0 })
    await reloaded.load()
    expect(reloaded.db.settings).toMatchObject({ language: 'zh', showCompleted: false, aiAccess: true })
  })

  it('replaceDatabase resets without merging', async () => {
    store.createNote({ title: 'Gone' })
    store.replaceDatabase(createDefaultDatabase('en'))
    await store.flush()
    expect(store.db.notes).toHaveLength(0)
  })
})
