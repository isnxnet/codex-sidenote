import { describe, expect, it } from 'vitest'
import {
  APP_VERSION,
  BUILTIN_CATEGORIES,
  DATA_VERSION,
  builtinCategoryName,
  createDefaultDatabase,
  createNote,
  isBuiltinCategory,
  notePreview,
  wordCount,
} from '../src/shared/model'
import { createTranslator } from '../src/shared/i18n'

describe('model', () => {
  it('creates a versioned database with the six default categories', () => {
    const db = createDefaultDatabase('en')
    expect(db.version).toBe(DATA_VERSION)
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(db.categories).toHaveLength(6)
    expect(db.categories.map((category) => category.id)).toEqual(BUILTIN_CATEGORIES.map((entry) => entry.id))
    expect(db.settings.language).toBe('en')
    expect(db.settings.defaultCategoryId).toBe('quick-notes')
    expect(db.notes).toEqual([])
  })

  it('names built-in categories through the dictionary but keeps custom names', () => {
    const t = createTranslator('zh')
    const category = { ...BUILTIN_CATEGORIES[0]!, name: BUILTIN_CATEGORIES[0]!.key, order: 0 }
    expect(builtinCategoryName(category.id, t)).toBe(t(category.key))
    expect(isBuiltinCategory({ ...category, id: 'mine' })).toBe(false)
    expect(isBuiltinCategory(category)).toBe(true)
    expect(notePreview('<p>Hello <strong>world</strong></p>')).toContain('Hello world')
    expect(notePreview('<p>&nbsp;</p>')).toBe('')
  })

  it('creates notes inside a valid category with sane defaults', () => {
    const db = createDefaultDatabase('en')
    const note = createNote({ title: 'Draft', body: '<p>body</p>' })
    expect(note.title).toBe('Draft')
    expect(db.categories.some((category) => category.id === note.categoryId)).toBe(true)
    expect(note.pinned).toBe(false)
    expect(note.deletedAt).toBeNull()
    expect(note.rev).toBe(1)
  })

  it('counts CJK characters as words', () => {
    expect(wordCount('<p>one two three</p>')).toBe(3)
    expect(wordCount('<p>你好 世界</p>')).toBe(4)
    expect(wordCount('<p>Hello 你好 world</p>')).toBe(4)
    expect(wordCount('')).toBe(0)
  })
})
