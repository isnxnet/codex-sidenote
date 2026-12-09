import type { Database, Note } from './model'
import { notePreview } from './model'
import { fromDateInput, now, startOfDay, uid } from './util'

export type Priority = 'low' | 'medium' | 'high'
export const PRIORITIES: Priority[] = ['low', 'medium', 'high']

export interface TaskItem {
  id: string
  noteId: string
  noteTitle: string
  noteCategoryId: string
  project: string | null
  text: string
  checked: boolean
  due: number | null
  dueRaw: string | null
  priority: Priority | null
  depth: number
  order: number
}

export type TaskFilter = 'all' | 'open' | 'done' | 'today' | 'overdue'

function parseHtml(html: string): HTMLDivElement | null {
  if (typeof document === 'undefined') return null
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

export function taskElements(html: string): HTMLElement[] {
  const host = parseHtml(html)
  if (!host) return []
  return Array.from(host.querySelectorAll<HTMLElement>('li[data-checked]'))
}

/** Assigns stable ids to checklist items and strips ids from plain list items. */
export function ensureTaskIds(html: string): { html: string; changed: boolean } {
  const host = parseHtml(html)
  if (!host) return { html, changed: false }
  let changed = false
  for (const li of Array.from(host.querySelectorAll('li'))) {
    const isTask = li.getAttribute('data-checked') === 'true' || li.getAttribute('data-checked') === 'false'
    if (!isTask) {
      if (li.hasAttribute('data-task-id') || li.hasAttribute('data-due') || li.hasAttribute('data-priority')) {
        li.removeAttribute('data-task-id')
        li.removeAttribute('data-due')
        li.removeAttribute('data-priority')
        changed = true
      }
      continue
    }
    if (!li.getAttribute('data-task-id')) {
      li.setAttribute('data-task-id', uid('t_'))
      changed = true
    }
  }
  return { html: changed ? host.innerHTML : html, changed }
}

function depthOf(li: HTMLElement): number {
  let depth = 0
  let parent = li.parentElement
  while (parent) {
    if (parent.tagName === 'LI') depth += 1
    parent = parent.parentElement
  }
  return depth
}

function readPriority(li: HTMLElement): Priority | null {
  const value = li.getAttribute('data-priority')
  return value === 'low' || value === 'medium' || value === 'high' ? value : null
}

export function collectTasks(db: Database): TaskItem[] {
  const tasks: TaskItem[] = []
  const notes = db.notes.filter((note) => note.deletedAt === null)
  notes.forEach((note) => {
    taskElements(note.body).forEach((li, index) => {
      const dueRaw = li.getAttribute('data-due')
      tasks.push({
        id: li.getAttribute('data-task-id') || `${note.id}:${index}`,
        noteId: note.id,
        noteTitle: note.title || notePreview(note.body, 60) || '',
        noteCategoryId: note.categoryId,
        project: note.project,
        text: (li.textContent ?? '').trim() || '',
        checked: li.getAttribute('data-checked') === 'true',
        due: fromDateInput(dueRaw),
        dueRaw,
        priority: readPriority(li),
        depth: depthOf(li),
        order: index,
      })
    })
  })
  return tasks
}

export function taskProgress(html: string): { done: number; total: number } {
  const items = taskElements(html)
  let done = 0
  for (const li of items) if (li.getAttribute('data-checked') === 'true') done += 1
  return { done, total: items.length }
}

export function filterTasks(tasks: TaskItem[], filter: TaskFilter, showCompleted: boolean, reference = now()): TaskItem[] {
  const today = startOfDay(reference)
  const tomorrow = today + 24 * 60 * 60 * 1000
  return tasks.filter((task) => {
    switch (filter) {
      case 'open':
        return !task.checked
      case 'done':
        return task.checked
      case 'today':
        return !task.checked && task.due !== null && task.due >= today && task.due < tomorrow
      case 'overdue':
        return !task.checked && task.due !== null && task.due < today
      default:
        return showCompleted || !task.checked
    }
  })
}

export function sortTasks(tasks: TaskItem[]): TaskItem[] {
  const rank = (task: TaskItem) => (task.checked ? 2 : task.priority === 'high' ? 0 : 1)
  return [...tasks].sort((a, b) => {
    if (a.checked !== b.checked) return a.checked ? 1 : -1
    if (a.due !== null && b.due !== null && a.due !== b.due) return a.due - b.due
    if (a.due !== null && b.due === null) return -1
    if (a.due === null && b.due !== null) return 1
    const r = rank(a) - rank(b)
    if (r !== 0) return r
    return a.order - b.order
  })
}

/** Rewrites a single task inside a note body; returns the new body, unmodified on miss. */
export function mutateTask(
  html: string,
  taskId: string,
  patch: { checked?: boolean; due?: string | null; priority?: Priority | null; text?: string },
): string {
  const host = parseHtml(html)
  if (!host) return html
  const li = Array.from(host.querySelectorAll<HTMLElement>('li[data-task-id]')).find(
    (entry) => entry.getAttribute('data-task-id') === taskId,
  )
  if (!li) return html
  if (patch.checked !== undefined) li.setAttribute('data-checked', patch.checked ? 'true' : 'false')
  if (patch.due !== undefined) {
    if (patch.due) li.setAttribute('data-due', patch.due)
    else li.removeAttribute('data-due')
  }
  if (patch.priority !== undefined) {
    if (patch.priority) li.setAttribute('data-priority', patch.priority)
    else li.removeAttribute('data-priority')
  }
  if (patch.text !== undefined) li.textContent = patch.text
  return host.innerHTML
}

/** Rewrites every occurrence of a task id (ids are unique per note). */
export function mutateTaskInNote(note: Note, taskId: string, patch: Parameters<typeof mutateTask>[2]): string {
  return mutateTask(note.body, taskId, patch)
}

export function unfinishedPrompt(tasks: TaskItem[], locale: 'en' | 'zh', heading = ''): string {
  const open = tasks.filter((task) => !task.checked)
  const lines = open.map((task) => {
    const bits = [task.text || '(untitled task)']
    if (task.priority) bits.push(locale === 'zh' ? `优先级：${task.priority}` : `priority: ${task.priority}`)
    if (task.dueRaw) bits.push(locale === 'zh' ? `截止：${task.dueRaw}` : `due: ${task.dueRaw}`)
    if (task.noteTitle) bits.push(locale === 'zh' ? `来源：${task.noteTitle}` : `from: ${task.noteTitle}`)
    return `- [ ] ${bits.join(' · ')}`
  })
  const title = heading || (locale === 'zh' ? '未完成任务' : 'Unfinished tasks')
  const intro =
    locale === 'zh'
      ? '以下是我笔记中尚未完成的任务。请帮我按优先级制定一个简洁的实施计划，并指出最先要做的几件事：'
      : 'Here are the incomplete tasks from my notes. Please propose a concise implementation plan in priority order and point out what to do first:'
  return `${title}\n\n${intro}\n\n${lines.join('\n')}\n`
}

export function noteTaskSummary(note: Note): { done: number; total: number } {
  return taskProgress(note.body)
}
