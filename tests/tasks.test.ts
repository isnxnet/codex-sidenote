import { describe, expect, it } from 'vitest'
import { createDefaultDatabase, createNote } from '../src/shared/model'
import {
  collectTasks,
  filterTasks,
  mutateTask,
  mutateTaskInNote,
  noteTaskSummary,
  sortTasks,
  taskProgress,
  unfinishedPrompt,
} from '../src/shared/tasks'
import { htmlToMarkdown } from '../src/shared/html'

const DAY = 86_400_000
const pad = (value: number): string => String(value).padStart(2, '0')
const iso = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const today = iso(new Date())
const yesterday = iso(new Date(Date.now() - DAY))
const tomorrow = iso(new Date(Date.now() + DAY))

const body = `<ul>
  <li data-checked="false" data-task-id="a" data-priority="high" data-due="${today}">Today high</li>
  <li data-checked="false" data-task-id="b" data-due="${yesterday}">Overdue</li>
  <li data-checked="true" data-task-id="c">Done</li>
  <li data-checked="false" data-task-id="d">Plain</li>
</ul>`

const db = () => {
  const database = createDefaultDatabase('en')
  const note = createNote({ title: 'Tasks', body })
  database.notes.push(note)
  return { database, note }
}

describe('tasks', () => {
  it('collects tasks from note bodies without duplicating them', () => {
    const { database } = db()
    const tasks = collectTasks(database)
    expect(tasks.map((task) => task.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(tasks[0]).toMatchObject({ noteTitle: 'Tasks', priority: 'high', checked: false, dueRaw: today, due: expect.any(Number) })
  })

  it('filters all, open, done, today and overdue', () => {
    const { database } = db()
    const tasks = collectTasks(database)
    const ids = (filter: Parameters<typeof filterTasks>[1]) => filterTasks(tasks, filter, true).map((task) => task.id)
    expect(ids('all')).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd']))
    expect(ids('open')).not.toContain('c')
    expect(ids('done')).toEqual(['c'])
    expect(ids('today')).toEqual(['a'])
    expect(ids('overdue')).toEqual(['b'])
    expect(filterTasks(tasks, 'all', false).map((task) => task.id)).not.toContain('c')
  })

  it('sorts open tasks before done, overdue before undated', () => {
    const { database } = db()
    const sorted = sortTasks(collectTasks(database))
    expect(sorted[sorted.length - 1]!.checked).toBe(true)
    expect(sorted.findIndex((task) => task.id === 'b')).toBeLessThan(sorted.findIndex((task) => task.id === 'd'))
  })

  it('mutates checked, due, priority and text in place and preserves the rest', () => {
    const { note } = db()
    let html = mutateTask(note.body, 'a', { checked: true, priority: 'low', due: tomorrow })
    expect(html).toContain('data-checked="true"')
    expect(html).toContain('data-priority="low"')
    expect(html).toContain(`data-due="${tomorrow}"`)
    html = mutateTask(html, 'b', { due: null })
    expect(html).not.toMatch(/data-task-id="b"[^>]*data-due/)
    html = mutateTask(html, 'nope', { checked: true })
    expect(html).not.toContain('data-task-id="nope"')
    expect(mutateTaskInNote(note, 'd', { text: 'Renamed' })).toContain('Renamed')
  })

  it('reports progress', () => {
    const { database, note } = db()
    expect(taskProgress(note.body)).toEqual({ done: 1, total: 4 })
    expect(noteTaskSummary(note)).toEqual({ done: 1, total: 4 })
    expect(database.notes).toHaveLength(1)
  })

  it('builds an unfinished-task prompt without completed or duplicated tasks', () => {
    const { database } = db()
    const prompt = unfinishedPrompt(collectTasks(database), 'en', 'Plan')
    expect(prompt).toContain('Plan')
    expect(prompt).toContain('Today high')
    expect(prompt).not.toContain('Done')
    expect(prompt).not.toContain('- [ ] Done')
  })

  it('keeps markdown export of task metadata intact', () => {
    const md = htmlToMarkdown(body)
    expect(md).toMatch(/- \[x\] Done/)
    expect(md).toMatch(/- \[ \] Today high/)
  })
})
