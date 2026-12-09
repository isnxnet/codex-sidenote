import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDefaultDatabase, createNote, type Database } from '../src/shared/model'
import { MemoryStorageAdapter } from '../src/shared/storage'
import { createSideNote } from '../src/shared/ui/app'
import type { SideNoteHandle } from '../src/shared/host'

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function click(target: Element | null): void {
  if (!target) throw new Error('missing element')
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function edit(editor: HTMLElement, html: string): void {
  editor.innerHTML = html
  editor.dispatchEvent(new Event('input', { bubbles: true }))
}

function readDatabase(adapter: MemoryStorageAdapter): Database {
  return JSON.parse(adapter.primary ?? '{}') as Database
}

function seed(adapter: MemoryStorageAdapter, patch: Partial<Database> = {}): void {
  adapter.primary = JSON.stringify({ ...createDefaultDatabase('en'), ...patch })
}

describe('SideNote app', () => {
  let root: HTMLElement
  let adapter: MemoryStorageAdapter
  let handle: SideNoteHandle | null

  beforeEach(() => {
    document.body.innerHTML = '<div id="sidenote"></div>'
    root = document.getElementById('sidenote') as HTMLElement
    adapter = new MemoryStorageAdapter()
    handle = null
  })

  afterEach(() => {
    handle?.dispose()
    handle = null
  })

  async function mount(): Promise<void> {
    handle = createSideNote(root, { storage: adapter, language: 'en' })
    await tick()
  }

  it('inherits the host theme instead of forcing its own', async () => {
    document.documentElement.dataset.theme = 'dark'
    await mount()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(root.querySelector('.sn-app')?.hasAttribute('data-theme')).toBe(false)
    expect((root.querySelector('.sn-app') as HTMLElement).style.background).toBe('')
    document.documentElement.dataset.theme = 'light'
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('renders the compact shell with default categories', async () => {
    await mount()
    expect(root.querySelector('.sn-brand-name')?.textContent).toBe('SideNote')
    expect(root.querySelector('[data-act="new"]')).toBeTruthy()
    expect(root.querySelector('[data-act="search"]')).toBeTruthy()
    expect(root.querySelector('[data-act="settings"]')).toBeTruthy()
    const filters = Array.from(root.querySelectorAll('[data-act="filter"][data-filter]')).map((node) => node.getAttribute('data-filter'))
    expect(filters).toEqual(['all', 'pinned', 'quick-notes', 'todo', 'projects', 'ideas', 'bugs', 'personal'])
    expect(root.querySelector('.sn-empty-title')?.textContent).toBe('Nothing here yet')
  })

  it('creates a note and autosaves title and body', async () => {
    await mount()
    click(root.querySelector('[data-act="new"]'))

    const title = root.querySelector<HTMLInputElement>('.sn-title')
    expect(title).toBeTruthy()
    expect(root.querySelector('.sn-detail')).toBeTruthy()
    type(title!, 'Groceries')
    edit(root.querySelector<HTMLElement>('.sn-editor')!, '<p>Milk and bread</p>')

    await handle!.flush()
    const db = readDatabase(adapter)
    expect(db.notes).toHaveLength(1)
    expect(db.notes[0]!.title).toBe('Groceries')
    expect(db.notes[0]!.body).toContain('Milk and bread')
    expect(db.settings.lastNoteId).toBe(db.notes[0]!.id)
  })

  it('collects checklist items into the Tasks view without duplicating the note', async () => {
    await mount()
    click(root.querySelector('[data-act="new"]'))
    edit(
      root.querySelector<HTMLElement>('.sn-editor')!,
      '<p>Release plan</p><ul data-type="checklist"><li data-checked="false"><span>Write changelog</span></li><li data-checked="false"><span>Tag build</span></li></ul>',
    )
    await handle!.flush()

    const saved = readDatabase(adapter).notes[0]!
    expect(saved.body).toMatch(/data-task-id="[^"]+"/)

    click(root.querySelector('[data-act="tab-tasks"]'))
    const rows = root.querySelectorAll('.sn-task')
    expect(rows).toHaveLength(2)
    expect(Array.from(rows).map((row) => row.querySelector('.sn-task-text')?.textContent)).toEqual(['Write changelog', 'Tag build'])

    click(root.querySelector('[data-act="toggle-task"]'))
    click(root.querySelector('[data-act="task-filter"][data-filter="done"]'))
    expect(root.querySelectorAll('.sn-task')).toHaveLength(1)
    await handle!.flush()
    expect(readDatabase(adapter).notes[0]!.body).toContain('data-checked="true"')
  })

  it('filters the note list by search and category', async () => {
    const db = createDefaultDatabase('en')
    db.notes = [
      createNote({ title: 'API bugs', categoryId: 'bugs', body: '<p>login fails</p>' }),
      createNote({ title: 'Weekend ideas', categoryId: 'ideas', body: '<p>hike</p>' }),
    ]
    seed(adapter, db)
    await mount()
    expect(root.querySelectorAll('.sn-card')).toHaveLength(2)

    click(root.querySelector('[data-act="filter"][data-filter="ideas"]'))
    expect(root.querySelectorAll('.sn-card')).toHaveLength(1)
    expect(root.querySelector('.sn-card')?.textContent).toContain('Weekend ideas')

    click(root.querySelector('[data-act="search"]'))
    type(root.querySelector<HTMLInputElement>('.sn-search-input')!, 'login')
    click(root.querySelector('[data-act="filter"][data-filter="all"]'))
    expect(root.querySelectorAll('.sn-card')).toHaveLength(1)
    expect(root.querySelector('.sn-card')?.textContent).toContain('API bugs')
  })

  it('restores notes from the trash', async () => {
    const db = createDefaultDatabase('en')
    db.notes = [createNote({ title: 'Throw me away', body: '<p>gone</p>' })]
    seed(adapter, db)
    await mount()

    click(root.querySelector('[data-act="card-menu"]'))
    const remove = Array.from(document.querySelectorAll('.sn-menu-item')).find((node) => node.textContent?.includes('Move to trash'))
    click(remove as Element)
    await handle!.flush()
    expect(readDatabase(adapter).notes[0]!.deletedAt).not.toBeNull()

    click(root.querySelector('[data-act="trash"]'))
    click(root.querySelector('[data-act="restore"]'))
    await handle!.flush()
    expect(readDatabase(adapter).notes[0]!.deletedAt).toBeNull()
  })
})
