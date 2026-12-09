import { describe, expect, it } from 'vitest'
import { createDefaultDatabase, createNote } from '../src/shared/model'
import { matchesQuery, searchNotes } from '../src/shared/search'
import { createTranslator, detectLanguage, missingTranslations, translationKeys } from '../src/shared/i18n'

describe('search', () => {
  const db = () => {
    const database = createDefaultDatabase('en')
    database.tags.push({ id: 'tg1', name: 'urgent', color: 'coral' })
    database.notes.push(
      createNote({ title: 'Release plan', body: '<p>Ship the <strong>panel</strong> Friday</p>', tagIds: ['tg1'], project: 'alpha' }),
      createNote({ title: 'Groceries', body: '<p>milk and bread</p>' }),
      createNote({ title: 'Bug log', body: '<p>Panel flickers in dark theme</p>', project: 'beta' }),
    )
    return database
  }

  it('finds notes by title, body and tags', () => {
    const hits = searchNotes(db(), 'panel')
    expect(hits).toHaveLength(2)
    expect(hits.every((hit) => hit.note.title !== 'Groceries')).toBe(true)
    expect(searchNotes(db(), 'urgent').map((hit) => hit.note.title)).toContain('Release plan')
    expect(searchNotes(db(), 'alpha').map((hit) => hit.note.title)).toContain('Release plan')
  })

  it('is case-insensitive, trims and searches CJK', () => {
    const database = db()
    expect(searchNotes(database, '  PANEL  ')).toHaveLength(2)
    database.notes.push(createNote({ title: '周报', body: '<p>记录本周进展</p>' }))
    expect(searchNotes(database, '周报')).toHaveLength(1)
    expect(searchNotes(database, '进展')).toHaveLength(1)
  })

  it('requires every token but returns empty for blank queries', () => {
    expect(searchNotes(db(), 'panel friday')).toHaveLength(1)
    expect(searchNotes(db(), '   ')).toHaveLength(0)
    expect(matchesQuery('hello world', 'world')).toBe(true)
    expect(matchesQuery('hello world', 'nope')).toBe(false)
  })

  it('excludes trashed notes', () => {
    const database = db()
    database.notes[1]!.deletedAt = Date.now()
    expect(searchNotes(database, 'milk')).toHaveLength(0)
  })
})

describe('i18n', () => {
  it('has key parity between English and Chinese', () => {
    expect(missingTranslations()).toEqual([])
    expect(translationKeys('en').length).toBeGreaterThan(150)
    expect(translationKeys('en').length).toBe(translationKeys('zh').length)
  })

  it('interpolates variables and translates category names', () => {
    const t = createTranslator('zh')
    expect(t('tasks.progress', { done: 2, total: 5 })).toContain('2')
    expect(t('category.quick')).toBe('速记')
    expect(createTranslator('en')('category.quick')).toBe('Quick Notes')
  })

  it('falls back to English and then the key itself', () => {
    const t = createTranslator('en')
    expect(t('does.not.exist')).toBe('does.not.exist')
    expect(t('app.name')).toBe('SideNote')
  })

  it('detects the host language', () => {
    window.localStorage.removeItem('sidenote.language')
    const previousLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language')
    const previousLanguages = Object.getOwnPropertyDescriptor(window.navigator, 'languages')
    Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true })
    Object.defineProperty(window.navigator, 'languages', { value: ['zh-CN'], configurable: true })
    expect(detectLanguage()).toBe('zh')
    Object.defineProperty(window.navigator, 'language', { value: 'fr-FR', configurable: true })
    Object.defineProperty(window.navigator, 'languages', { value: ['fr-FR'], configurable: true })
    expect(detectLanguage()).toBe('en')
    if (previousLanguage) Object.defineProperty(window.navigator, 'language', previousLanguage)
    if (previousLanguages) Object.defineProperty(window.navigator, 'languages', previousLanguages)
  })
})
