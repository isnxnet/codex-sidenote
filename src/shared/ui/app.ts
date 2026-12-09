import {
  APP_VERSION,
  NOTE_COLORS,
  builtinCategoryName,
  createDefaultDatabase,
  isBuiltinCategory,
  notePreview,
  wordCount,
  type Category,
  type Database,
  type Language,
  type Note,
  type PastelColor,
} from '../model'
import { NoteStore, type SaveStatus } from '../storage'
import { createTranslator, detectLanguage, storeLanguage, type Translator } from '../i18n'
import { markdownToHtml, textToHtml } from '../html'
import { EditorController, type SlashState } from '../editor/editor'
import type { FormatAction } from '../editor/commands'
import { searchNotes } from '../search'
import {
  PRIORITIES,
  collectTasks,
  ensureTaskIds,
  filterTasks,
  mutateTaskInNote,
  noteTaskSummary,
  sortTasks,
  taskProgress,
  unfinishedPrompt,
  type Priority,
  type TaskFilter,
  type TaskItem,
} from '../tasks'
import { dueLabel, exportJson, exportMarkdown, exportNoteJson, importText, mergeImport, noteAsPrompt, noteToMarkdown } from '../importExport'
import { escapeHtml, formatDate, relativeTime, toDateInput, uid } from '../util'
import { el, fill, svg } from './dom'
import { icons, type IconName } from './icons'
import { ModalLayer, askNameColor, askText, confirmDialog, downloadText, pickTextFile } from './dialogs'
import { MenuLayer, type MenuItem } from './menus'
import type { HostProject, SendToChatMeta, SideNoteHost, SideNoteHandle } from '../host'

type View = 'browse' | 'note' | 'tasks' | 'trash'
type NoteFilter = 'all' | 'pinned' | 'project' | 'global' | 'trash' | string

interface SlashEntry {
  id: string
  icon: IconName
  label: string
  html?: string
  run?: () => void
}

const NEWLINE = '<br>'

function categoryLabel(category: Category, t: Translator): string {
  if (isBuiltinCategory(category) && category.name.startsWith('category.')) {
    return builtinCategoryName(category.id, t)
  }
  return category.name
}

function shortDate(value: number, lang: Language): string {
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(value)
}

/** Mount the shared notepad into a host element and return its lifecycle handle. */
export function createSideNote(root: HTMLElement, host: SideNoteHost): SideNoteHandle {
  const app = new SideNoteApp(root, host)
  void app.init()
  return {
    dispose: () => app.dispose(),
    openNote: (id: string) => app.openNoteById(id),
    flush: () => app.store.flush(),
  }
}

class SideNoteApp {
  readonly store: NoteStore
  private readonly host: SideNoteHost
  private readonly root: HTMLElement
  private readonly unsubscribers: Array<() => void> = []
  private t: Translator
  private lang: Language
  private project: HostProject | null = null
  private view: View = 'browse'
  private filter: NoteFilter = 'all'
  private activeNoteId: string | null = null
  private query = ''
  private searchOpen = false
  private taskFilter: TaskFilter = 'all'
  private editor: EditorController | null = null
  private titleEl: HTMLInputElement | null = null
  private metaEl: HTMLElement | null = null
  private footerStatusEl: HTMLElement | null = null
  private footerProgressEl: HTMLElement | null = null
  private slashEl: HTMLElement | null = null
  private slashIndex = 0
  private slashEntries: SlashEntry[] = []
  private modal!: ModalLayer
  private menus!: MenuLayer
  private toast!: { show: (text: string, tone?: 'info' | 'error') => void; dispose: () => void }
  private disposed = false

  private ui!: {
    app: HTMLElement
    tasksBadge: HTMLElement
    notesTab: HTMLButtonElement
    tasksTab: HTMLButtonElement
    searchWrap: HTMLElement
    searchInput: HTMLInputElement
    main: HTMLElement
    layer: HTMLElement
    newBtn: HTMLButtonElement
    searchBtn: HTMLButtonElement
    settingsBtn: HTMLButtonElement
    menuBtn: HTMLButtonElement
  }

  constructor(root: HTMLElement, host: SideNoteHost) {
    this.root = root
    this.host = host
    this.lang = host.language ?? detectLanguage()
    this.t = createTranslator(this.lang)
    this.store = new NoteStore({ adapter: host.storage, language: this.lang })
  }

  // ------------------------------------------------------------------ boot ---

  async init(): Promise<void> {
    const { recovered } = await this.store.load()
    this.lang = this.store.db.settings.language
    this.t = createTranslator(this.lang)
    this.project = this.host.project?.() ?? null
    this.migrateTaskIds()
    this.build()
    this.unsubscribers.push(
      this.store.subscribe(() => this.render()),
      this.store.onStatus((status) => this.syncStatus(status)),
      () => this.modal.dispose(),
      () => this.menus.dispose(),
    )
    this.unsubscribers.push(this.host.onProjectChange?.(() => {
      this.project = this.host.project?.() ?? null
      this.render()
    }) ?? (() => {}))
    this.unsubscribers.push(() => this.toast.dispose())
    if (recovered) this.toast.show(this.t('toast.imported'))
    const last = this.store.db.settings.lastNoteId ? this.store.getNote(this.store.db.settings.lastNoteId) : undefined
    if (last && last.deletedAt === null) this.openNote(last.id)
    else this.render()
  }

  /** Give legacy checklists stable task ids once, before the first paint. */
  private migrateTaskIds(): void {
    for (const note of this.store.db.notes) {
      if (note.deletedAt !== null || !/data-checked/.test(note.body)) continue
      const next = ensureTaskIds(note.body)
      if (next.changed) this.store.updateNote(note.id, { body: next.html })
    }
    if (this.store.getStatus().status === 'saving') void this.store.flush()
  }

  private build(): void {
    const app = el('div', { class: 'sn-app', attrs: { 'data-sn': 'app' } })

    const header = el('header', { class: 'sn-header' })
    const brand = el('div', { class: 'sn-brand' }, [svg(icons.logo, 19), el('span', { class: 'sn-brand-name', text: this.t('app.name') })])
    const actions = el('div', { class: 'sn-header-actions' })
    const newBtn = this.iconButton(icons.plus, this.t('header.newNote'), 'new')
    const searchBtn = this.iconButton(icons.search, this.t('header.search'), 'search')
    const menuBtn = this.iconButton(icons.more, this.t('header.menu'), 'menu')
    const settingsBtn = this.iconButton(icons.settings, this.t('header.settings'), 'settings')
    fill(actions, [newBtn, searchBtn, menuBtn, settingsBtn])
    fill(header, [brand, actions])

    const tabs = el('div', { class: 'sn-tabs', attrs: { role: 'tablist' } })
    const notesTab = el('button', {
      class: 'sn-tab is-active',
      attrs: { type: 'button', role: 'tab', 'data-act': 'tab-notes' },
      html: `<span>${escapeHtml(this.t('view.notes'))}</span>`,
    }) as HTMLButtonElement
    const tasksBadge = el('span', { class: 'sn-tab-badge', text: '0' })
    const tasksTab = el('button', {
      class: 'sn-tab',
      attrs: { type: 'button', role: 'tab', 'data-act': 'tab-tasks' },
    }) as HTMLButtonElement
    fill(tasksTab, [el('span', { text: this.t('view.tasks') }), tasksBadge])
    fill(tabs, [notesTab, tasksTab])

    const searchWrap = el('div', { class: 'sn-searchbar is-hidden' })
    const searchInput = el('input', {
      class: 'sn-search-input',
      attrs: { type: 'search', placeholder: this.t('search.placeholder'), 'aria-label': this.t('header.search') },
    }) as HTMLInputElement
    const clearSearch = this.iconButton(icons.x, this.t('search.clear'), 'clear-search')
    fill(searchWrap, [svg(icons.search, 15), searchInput, clearSearch])

    const main = el('main', { class: 'sn-main' })
    const layer = el('div', { class: 'sn-layer' })

    fill(app, [header, tabs, searchWrap, main, layer])
    this.root.replaceChildren(app)
    this.root.classList.add('sn-root')

    this.ui = { app, tasksBadge, notesTab, tasksTab, searchWrap, searchInput, main, layer, newBtn, searchBtn, settingsBtn, menuBtn }
    this.modal = new ModalLayer(layer)
    this.menus = new MenuLayer(layer)
    this.toast = awaitableToaster(app)

    app.addEventListener('click', (event) => this.onClick(event))
    app.addEventListener('keydown', (event) => this.onKeydown(event))
    searchInput.addEventListener('input', () => {
      this.query = searchInput.value
      if (this.view !== 'browse') this.view = 'browse'
      this.render()
    })
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        this.closeSearch()
      }
    })
    this.updateChrome()
  }

  private iconButton(icon: string, label: string, act: string, extraClass = ''): HTMLButtonElement {
    const button = el('button', {
      class: `sn-icon-btn ${extraClass}`.trim(),
      title: label,
      attrs: { type: 'button', 'aria-label': label, 'data-act': act },
    }) as HTMLButtonElement
    button.append(svg(icon, 17))
    return button
  }

  // -------------------------------------------------------------- chrome ---

  private updateChrome(): void {
    this.ui.notesTab.classList.toggle('is-active', this.view !== 'tasks' && this.view !== 'trash')
    this.ui.tasksTab.classList.toggle('is-active', this.view === 'tasks')
    const open = collectTasks(this.store.db).filter((task) => !task.checked).length
    this.ui.tasksBadge.textContent = String(open)
    this.ui.tasksBadge.classList.toggle('is-zero', open === 0)
    this.ui.searchWrap.classList.toggle('is-hidden', !this.searchOpen)
    if (this.ui.searchInput.value !== this.query) this.ui.searchInput.value = this.query
    this.ui.notesTab.setAttribute('aria-selected', String(this.view !== 'tasks'))
    this.ui.tasksTab.setAttribute('aria-selected', String(this.view === 'tasks'))
    this.ui.notesTab.querySelector('span')!.textContent = this.t('view.notes')
    this.ui.tasksTab.querySelector('span')!.textContent = this.t('view.tasks')
    this.ui.searchInput.placeholder = this.t('search.placeholder')
    for (const [button, label] of [
      [this.ui.newBtn, this.t('header.newNote')],
      [this.ui.searchBtn, this.t('header.search')],
      [this.ui.menuBtn, this.t('header.menu')],
      [this.ui.settingsBtn, this.t('header.settings')],
    ] as Array<[HTMLButtonElement, string]>) {
      button.title = label
      button.setAttribute('aria-label', label)
    }
  }

  private syncStatus(status?: SaveStatus): void {
    if (!this.footerStatusEl) return
    const current = status ?? this.store.getStatus().status
    const labels: Record<SaveStatus, string> = {
      idle: this.t('note.saved'),
      saving: this.t('note.saving'),
      saved: this.t('note.saved'),
      error: this.t('note.saveFailed'),
    }
    this.footerStatusEl.dataset.status = current
    this.footerStatusEl.textContent = labels[current]
    this.footerStatusEl.title =
      current === 'saved' ? `${this.t('note.lastSaved')}: ${relativeTime(this.store.getStatus().at, this.lang)}` : ''
  }

  // ------------------------------------------------------------ rendering ---

  private render(): void {
    if (this.disposed) return
    this.updateChrome()
    if (this.view === 'note' && this.activeNoteId) {
      const note = this.store.getNote(this.activeNoteId)
      if (note && note.deletedAt === null) {
        if (this.editor && this.titleEl) this.syncDetail(note)
        else this.renderDetail(note)
        return
      }
      this.view = 'browse'
      this.activeNoteId = null
    }
    this.teardownEditor()
    if (this.view === 'tasks') this.renderTasks()
    else if (this.view === 'trash') this.renderTrash()
    else this.renderBrowse()
  }

  private renderBrowse(): void {
    const db = this.store.db
    const chips = this.buildNav()
    const body: Array<Node | null> = [chips]
    const searching = this.searchOpen && this.query.trim().length > 0
    if (!searching) body.push(this.buildQuickRow())
    body.push(this.buildNoteList(searching))
    fill(this.ui.main, body)
  }

  private buildNav(): HTMLElement {
    const nav = el('nav', { class: 'sn-nav', attrs: { 'aria-label': this.t('nav.categories') } })
    const chip = (label: string, value: NoteFilter, color?: PastelColor, extra?: string): HTMLButtonElement => {
      const button = el('button', {
        class: `sn-chip${this.filter === value && this.view === 'browse' ? ' is-active' : ''}${extra ? ` ${extra}` : ''}`,
        attrs: { type: 'button', 'data-act': 'filter', 'data-filter': value },
      }) as HTMLButtonElement
      if (color) button.append(el('span', { class: `sn-dot sn-color-${color}` }))
      button.append(el('span', { text: label }))
      return button
    }
    nav.append(chip(this.t('nav.allNotes'), 'all'))
    nav.append(chip(this.t('nav.pinned'), 'pinned', undefined, 'sn-chip-icon'))
    if (this.project) {
      nav.append(chip(this.t('nav.project'), 'project', undefined, 'sn-chip-icon'))
      nav.append(chip(this.t('nav.global'), 'global', undefined, 'sn-chip-icon'))
    }
    for (const category of this.sortedCategories()) {
      nav.append(chip(categoryLabel(category, this.t), category.id, category.color))
    }
    const add = el('button', {
      class: 'sn-chip sn-chip-ghost',
      title: this.t('nav.addCategory'),
      attrs: { type: 'button', 'data-act': 'manage-categories' },
    })
    add.append(svg(icons.plus, 13))
    nav.append(add)
    const trash = el('button', {
      class: `sn-chip sn-chip-trash${this.view === 'trash' ? ' is-active' : ''}`,
      attrs: { type: 'button', 'data-act': 'trash' },
    })
    fill(trash, [svg(icons.trash, 13), el('span', { text: this.t('nav.trash') })])
    nav.append(trash)
    return nav
  }

  private buildQuickRow(): HTMLElement {
    const row = el('div', { class: 'sn-quick' })
    const input = el('input', {
      class: 'sn-quick-input',
      attrs: { type: 'text', placeholder: this.t('notes.quickPlaceholder'), 'aria-label': this.t('notes.quickPlaceholder') },
    }) as HTMLInputElement
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      const value = input.value.trim()
      if (!value) return
      input.value = ''
      const note = this.store.createNote({
        body: textToHtml(value),
        categoryId: this.defaultCategoryId(),
        project: this.projectForNewNote(),
      })
      this.openNote(note.id)
    })
    const submit = this.iconButton(icons.plus, this.t('header.newNote'), 'quick-submit')
    submit.addEventListener('click', () => {
      if (!input.value.trim()) return
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    fill(row, [svg(icons.plus, 15), input, submit])
    return row
  }

  private buildNoteList(searching: boolean): HTMLElement {
    const section = el('section', { class: 'sn-list', attrs: { 'aria-live': 'polite' } })
    const db = this.store.db
    if (searching) {
      const hits = searchNotes(db, this.query)
      if (hits.length === 0) return this.emptyState(icons.search, this.t('search.empty'))
      for (const hit of hits) section.append(this.noteCard(hit.note, hit.snippet))
      return section
    }

    const notes = this.visibleNotes()
    const pinned = notes.filter((note) => note.pinned)
    const others = notes.filter((note) => !note.pinned)
    if (notes.length === 0) {
      return this.emptyState(icons.notebook, this.t('notes.empty.title'), this.t('notes.empty.body'), true)
    }
    if (pinned.length > 0) {
      section.append(el('div', { class: 'sn-group-label', text: this.t('notes.pinnedGroup') }))
      pinned.forEach((note) => section.append(this.noteCard(note)))
    }
    if (others.length > 0 && pinned.length > 0) {
      section.append(el('div', { class: 'sn-group-label', text: this.t('notes.othersGroup') }))
    }
    others.forEach((note) => section.append(this.noteCard(note)))
    this.bindDragReorder(section, notes)
    return section
  }

  private visibleNotes(): Note[] {
    const db = this.store.db
    const projectName = this.project?.name ?? null
    return db.notes
      .filter((note) => {
        if (note.deletedAt !== null) return false
        switch (this.filter) {
          case 'all':
            return true
          case 'pinned':
            return note.pinned
          case 'project':
            return projectName !== null && note.project === projectName
          case 'global':
            return note.project === null
          default:
            return note.categoryId === this.filter
        }
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        if (a.order !== b.order) return a.order - b.order
        return b.updatedAt - a.updatedAt
      })
  }

  private noteCard(note: Note, snippetOverride?: string): HTMLElement {
    const db = this.store.db
    const category = db.categories.find((entry) => entry.id === note.categoryId)
    const progress = noteTaskSummary(note)
    const snippet = snippetOverride ?? notePreview(note.body, 110)
    const card = el('article', {
      class: `sn-card${note.pinned ? ' is-pinned' : ''}${this.activeNoteId === note.id ? ' is-active' : ''}`,
      attrs: { 'data-act': 'open-note', 'data-id': note.id, draggable: 'true', tabindex: '0', role: 'button' },
    })
    const top = el('div', { class: 'sn-card-top' }, [
      el('span', { class: `sn-dot sn-color-${category?.color ?? 'slate'}` }),
      el('span', { class: 'sn-card-cat', text: category ? categoryLabel(category, this.t) : '' }),
      el('span', { class: 'sn-card-time', text: relativeTime(note.updatedAt, this.lang) }),
      (() => {
        const more = el('button', {
          class: 'sn-card-more',
          title: this.t('note.tags'),
          attrs: { type: 'button', 'data-act': 'card-menu', 'data-id': note.id, 'aria-label': this.t('header.menu') },
        })
        more.append(svg(icons.more, 15))
        return more
      })(),
    ])
    const title = el('h3', { class: `sn-card-title${note.title.trim() ? '' : ' is-preview'}`, text: note.title.trim() || notePreview(note.body, 60) || this.t('notes.untitled') })
    const body = el('p', { class: 'sn-card-snippet', text: snippet || this.t('notes.noPreview') })
    const foot = el('div', { class: 'sn-card-foot' })
    if (note.pinned) foot.append(el('span', { class: 'sn-card-pill' }, [svg(icons.pin, 11), el('span', { text: this.t('nav.pinned') })]))
    if (note.project && note.project !== this.project?.name) {
      foot.append(el('span', { class: 'sn-card-pill', text: note.project }))
    }
    for (const tagId of note.tagIds.slice(0, 3)) {
      const tag = db.tags.find((entry) => entry.id === tagId)
      if (tag) foot.append(el('span', { class: `sn-tag-dot sn-color-${tag.color}`, title: tag.name }))
    }
    if (progress.total > 0) {
      foot.append(
        el('span', { class: `sn-card-progress${progress.done === progress.total ? ' is-done' : ''}`, title: this.t('notes.taskProgress') }, [
          svg(icons.check, 11),
          el('span', { text: `${progress.done}/${progress.total}` }),
        ]),
      )
    } else if (wordCount(note.body) > 0) {
      foot.append(el('span', { class: 'sn-card-words', text: `${wordCount(note.body)} ${this.t('note.words')}` }))
    }
    fill(card, [top, title, body, foot])
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        this.openNote(note.id)
      }
    })
    return card
  }

  private emptyState(icon: string, title: string, body?: string, cta = false): HTMLElement {
    const state = el('div', { class: 'sn-empty' }, [
      el('div', { class: 'sn-empty-icon' }, [svg(icon, 26)]),
      el('h3', { class: 'sn-empty-title', text: title }),
      body ? el('p', { class: 'sn-empty-body', text: body }) : null,
    ])
    if (cta) {
      const button = el('button', { class: 'sn-btn sn-btn-primary sn-empty-cta', text: this.t('notes.empty.cta'), attrs: { type: 'button', 'data-act': 'new' } })
      state.append(button)
    }
    return state
  }

  // -------------------------------------------------------------- detail ---

  private openNote(id: string): void {
    const note = this.store.getNote(id)
    if (!note || note.deletedAt !== null) return
    this.query = ''
    this.searchOpen = false
    if (this.store.db.settings.lastNoteId !== id) this.store.setLastNote(id)
    this.view = 'note'
    this.activeNoteId = id
    this.renderDetail(note)
    this.updateChrome()
  }

  openNoteById(id: string): void {
    this.openNote(id)
  }

  private renderDetail(note: Note): void {
    this.teardownEditor()
    this.activeNoteId = note.id
    const detail = el('div', { class: 'sn-detail', attrs: { 'data-note': note.id } })
    const bar = el('div', { class: 'sn-detail-bar' })
    const back = this.iconButton(icons.back, this.t('header.back'), 'back')
    const pin = this.iconButton(note.pinned ? icons.unpin : icons.pin, note.pinned ? this.t('note.unpin') : this.t('note.pin'), 'pin')
    pin.dataset.pinned = String(note.pinned)
    const more = this.iconButton(icons.more, this.t('header.menu'), 'note-menu')
    fill(bar, [back, el('span', { class: 'sn-detail-spacer' }), pin, more])

    const scroll = el('div', { class: 'sn-detail-scroll' })
    const title = el('input', {
      class: 'sn-title',
      attrs: { type: 'text', placeholder: this.t('note.titlePlaceholder'), value: note.title, 'aria-label': this.t('note.titlePlaceholder') },
    }) as HTMLInputElement
    title.addEventListener('input', () => {
      this.store.updateNote(note.id, { title: title.value })
    })
    this.titleEl = title

    const meta = el('div', { class: 'sn-meta' })
    this.metaEl = meta

    const toolbar = this.buildToolbar()

    const editorWrap = el('div', { class: 'sn-editor-wrap' })
    const editorNode = el('div', { class: 'sn-editor', attrs: { 'data-placeholder': this.t('note.bodyPlaceholder') } })
    editorWrap.append(editorNode)

    const footer = el('footer', { class: 'sn-detail-footer' })
    const status = el('span', { class: 'sn-save-status', attrs: { 'data-status': 'saved' } })
    this.footerStatusEl = status
    const progress = el('span', { class: 'sn-footer-progress' })
    this.footerProgressEl = progress
    const words = el('span', { class: 'sn-footer-words' })
    fill(footer, [status, el('span', { class: 'sn-footer-spacer' }), progress, words])

    fill(scroll, [title, meta, toolbar, editorWrap])
    fill(detail, [bar, scroll, footer])
    fill(this.ui.main, [detail])

    this.editor = new EditorController(editorNode, {
      onChange: (html) => {
        const next = ensureTaskIds(html)
        this.store.updateNote(note.id, { body: next.html })
        words.textContent = `${wordCount(html)} ${this.t('note.words')}`
      },
      onSlash: (state) => this.showSlash(state),
      onSlashKey: (key) => this.onSlashKey(key),
      onFocusChange: (focused) => detail.classList.toggle('is-editing', focused),
    })
    this.editor.setNote(note.body, true)
    this.syncDetail(note)
    this.syncStatus()
    words.textContent = `${wordCount(note.body)} ${this.t('note.words')}`
    requestAnimationFrame(() => {
      if (this.editor && document.activeElement !== title) this.editor.focus()
    })
  }

  private syncDetail(note: Note): void {
    if (!this.editor) return
    if (this.titleEl && document.activeElement !== this.titleEl && this.titleEl.value !== note.title) {
      this.titleEl.value = note.title
    }
    if (this.editor && document.activeElement !== this.editor.root && this.editor.getHtml() !== note.body) {
      this.editor.setNote(note.body)
    }
    if (this.metaEl) this.paintMeta(note)
    if (this.footerProgressEl) {
      const progress = taskProgress(note.body)
      this.footerProgressEl.classList.toggle('is-hidden', progress.total === 0)
      this.footerProgressEl.textContent = progress.total
        ? this.t('tasks.progress', { done: progress.done, total: progress.total })
        : ''
      this.footerProgressEl.dataset.done = String(progress.done === progress.total && progress.total > 0)
    }
    const pinButton = this.ui.main.querySelector<HTMLButtonElement>('[data-act="pin"]')
    if (pinButton) {
      const pinned = note.pinned
      pinButton.dataset.pinned = String(pinned)
      pinButton.title = pinned ? this.t('note.unpin') : this.t('note.pin')
      pinButton.setAttribute('aria-label', pinButton.title)
      fill(pinButton, [svg(pinned ? icons.unpin : icons.pin, 17)])
    }
    this.syncStatus()
  }

  private paintMeta(note: Note): void {
    const db = this.store.db
    const category = db.categories.find((entry) => entry.id === note.categoryId)
    const meta = this.metaEl
    if (!meta) return
    const catButton = el('button', {
      class: 'sn-meta-chip',
      attrs: { type: 'button', 'data-act': 'note-category' },
    })
    fill(catButton, [el('span', { class: `sn-dot sn-color-${category?.color ?? 'slate'}` }), el('span', { text: category ? categoryLabel(category, this.t) : this.t('nav.categories') })])
    const nodes: Array<Node | null> = [catButton]
    if (note.project) {
      nodes.push(el('span', { class: 'sn-meta-chip is-muted', title: `${this.t('note.project')}: ${note.project}` }, [svg(icons.folder, 12), el('span', { text: note.project })]))
    }
    for (const tagId of note.tagIds) {
      const tag = db.tags.find((entry) => entry.id === tagId)
      if (!tag) continue
      const tagChip = el('span', { class: 'sn-tag' }, [el('span', { class: `sn-tag-dot sn-color-${tag.color}` }), el('span', { text: tag.name })])
      const remove = el('button', { class: 'sn-tag-remove', title: this.t('dialog.delete'), attrs: { type: 'button', 'data-act': 'remove-tag', 'data-tag': tag.id } })
      remove.append(svg(icons.x, 10))
      tagChip.append(remove)
      nodes.push(tagChip)
    }
    const addTag = el('button', { class: 'sn-meta-chip is-ghost', attrs: { type: 'button', 'data-act': 'add-tag' } })
    fill(addTag, [svg(icons.plus, 12), el('span', { text: this.t('note.addTag') })])
    nodes.push(addTag)
    nodes.push(el('span', { class: 'sn-meta-date', title: formatDate(note.createdAt, this.lang), text: shortDate(note.createdAt, this.lang) }))
    fill(meta, nodes)
  }

  private buildToolbar(): HTMLElement {
    const bar = el('div', { class: 'sn-toolbar', attrs: { role: 'toolbar', 'aria-label': this.t('editing.hint') } })
    const group = (buttons: Array<[IconName, string, string, string?]>, divider = true): void => {
      for (const [icon, label, action, command] of buttons) {
        const button = el('button', {
          class: 'sn-tool-btn',
          title: label,
          attrs: { type: 'button', 'data-act': action, ...(command ? { 'data-cmd': command } : {}), 'aria-label': label, tabindex: '-1' },
        })
        button.append(svg(icons[icon], 16))
        bar.append(button)
      }
      if (divider) bar.append(el('span', { class: 'sn-tool-sep' }))
    }
    group([
      ['bold', this.t('toolbar.bold'), 'format', 'bold'],
      ['italic', this.t('toolbar.italic'), 'format', 'italic'],
      ['underline', this.t('toolbar.underline'), 'format', 'underline'],
      ['strike', this.t('toolbar.strike'), 'format', 'strike'],
      ['highlight', this.t('toolbar.highlight'), 'highlight'],
    ])
    group([
      ['h1', this.t('toolbar.h1'), 'format', 'h1'],
      ['h2', this.t('toolbar.h2'), 'format', 'h2'],
      ['h3', this.t('toolbar.h3'), 'format', 'h3'],
    ])
    group([
      ['bullet', this.t('toolbar.bullet'), 'format', 'bullet'],
      ['numbered', this.t('toolbar.numbered'), 'format', 'numbered'],
      ['checklist', this.t('toolbar.checklist'), 'checklist'],
      ['quote', this.t('toolbar.quote'), 'format', 'quote'],
    ])
    group([
      ['code', this.t('toolbar.code'), 'toggle-code'],
      ['link', this.t('toolbar.link'), 'link'],
      ['divider', this.t('toolbar.divider'), 'divider'],
    ])
    group(
      [
        ['undo', this.t('toolbar.undo'), 'undo'],
        ['redo', this.t('toolbar.redo'), 'redo'],
      ],
      false,
    )
    // Keep the editor selection while clicking formatting buttons.
    bar.addEventListener('mousedown', (event) => event.preventDefault())
    return bar
  }

  // --------------------------------------------------------------- tasks ---

  private renderTasks(): void {
    const db = this.store.db
    const all = collectTasks(db)
    const open = all.filter((task) => !task.checked)
    const doneCount = all.length - open.length
    const visible = sortTasks(filterTasks(all, this.taskFilter, this.store.db.settings.showCompleted))
    const container = el('div', { class: 'sn-tasks' })

    const head = el('div', { class: 'sn-tasks-head' })
    const progressBar = el('div', { class: 'sn-progress-bar' }, [el('span', { class: 'sn-progress-fill', attrs: { style: `width:${all.length ? Math.round((doneCount / all.length) * 100) : 0}%` } })])
    const send = el('button', {
      class: 'sn-btn sn-btn-ghost sn-send-tasks',
      title: this.t('tasks.sendUnfinished'),
      attrs: { type: 'button', 'data-act': 'send-tasks' },
    })
    fill(send, [svg(icons.sparkle, 14), el('span', { text: this.t('tasks.sendUnfinished') })])
    fill(head, [
      el('div', { class: 'sn-tasks-title-row' }, [
        el('h2', { class: 'sn-tasks-title', text: this.t('tasks.title') }),
        el('span', { class: 'sn-tasks-count', text: this.t('tasks.progress', { done: doneCount, total: all.length }) }),
        send,
      ]),
      progressBar,
    ])

    const filters = el('div', { class: 'sn-filters', attrs: { role: 'group' } })
    const filterDefs: Array<[TaskFilter, string]> = [
      ['all', 'tasks.filter.all'],
      ['open', 'tasks.filter.open'],
      ['done', 'tasks.filter.done'],
      ['today', 'tasks.filter.today'],
      ['overdue', 'tasks.filter.overdue'],
    ]
    for (const [value, key] of filterDefs) {
      const button = el('button', {
        class: `sn-filter${this.taskFilter === value ? ' is-active' : ''}`,
        text: this.t(key),
        attrs: { type: 'button', 'data-act': 'task-filter', 'data-filter': value },
      })
      filters.append(button)
    }
    const toggle = el('button', {
      class: 'sn-filter sn-filter-toggle',
      attrs: { type: 'button', 'data-act': 'toggle-completed', 'aria-pressed': String(this.store.db.settings.showCompleted) },
    })
    fill(toggle, [
      svg(this.store.db.settings.showCompleted ? icons.check : icons.x, 13),
      el('span', { text: this.store.db.settings.showCompleted ? this.t('tasks.hideCompleted') : this.t('tasks.showCompleted') }),
    ])
    filters.append(toggle)

    const list = el('div', { class: 'sn-task-list' })
    if (visible.length === 0) {
      list.append(this.emptyState(icons.task, this.t('tasks.empty'), this.t('tasks.empty.body')))
    } else {
      const groups = new Map<string, TaskItem[]>()
      for (const task of visible) {
        const bucket = groups.get(task.noteId)
        if (bucket) bucket.push(task)
        else groups.set(task.noteId, [task])
      }
      for (const [noteId, tasks] of groups) {
        const note = this.store.getNote(noteId)
        if (!note) continue
        const category = db.categories.find((entry) => entry.id === note.categoryId)
        const summary = taskProgress(note.body)
        const group = el('section', { class: 'sn-task-group' })
        const groupHead = el('button', {
          class: 'sn-task-group-head',
          attrs: { type: 'button', 'data-act': 'open-note', 'data-id': noteId },
        })
        fill(groupHead, [
          el('span', { class: `sn-dot sn-color-${category?.color ?? 'slate'}` }),
          el('span', { class: 'sn-task-group-title', text: note.title.trim() || notePreview(note.body, 40) || this.t('notes.untitled') }),
          el('span', { class: 'sn-task-group-count', text: `${summary.done}/${summary.total}` }),
        ])
        group.append(groupHead)
        for (const task of tasks) group.append(this.taskRow(task))
        list.append(group)
      }
    }
    fill(container, [head, filters, list])
    fill(this.ui.main, [container])
  }

  private taskRow(task: TaskItem): HTMLElement {
    const row = el('div', {
      class: `sn-task${task.checked ? ' is-done' : ''}${task.due !== null && !task.checked && task.due < startOfToday() ? ' is-overdue' : ''}`,
      attrs: { 'data-task': task.id, 'data-note': task.noteId },
    })
    const check = el('button', {
      class: 'sn-task-check',
      attrs: { type: 'button', 'data-act': 'toggle-task', 'data-task': task.id, 'data-note': task.noteId, 'aria-pressed': String(task.checked) },
    })
    check.append(svg(icons.check, 12))
    const text = el('button', {
      class: 'sn-task-text',
      attrs: { type: 'button', 'data-act': 'open-task-note', 'data-id': task.noteId, title: this.t('tasks.openNote') },
    })
    text.append(el('span', { text: task.text || this.t('notes.untitled') }))
    const badges = el('div', { class: 'sn-task-badges' })
    if (task.dueRaw) {
      const due = el('span', { class: 'sn-badge sn-badge-date', text: dueLabel(task.dueRaw, this.lang), attrs: { title: task.dueRaw } })
      badges.append(due)
    }
    if (task.priority) {
      badges.append(el('span', { class: `sn-badge sn-priority sn-priority-${task.priority}`, title: this.t(`tasks.priority.${task.priority}`) }, [svg(icons.flag, 11)]))
    }
    if (task.depth > 0) badges.append(el('span', { class: 'sn-badge sn-badge-sub', text: `↳${task.depth}` }))
    const menu = el('button', {
      class: 'sn-task-more',
      attrs: { type: 'button', 'data-act': 'task-menu', 'data-task': task.id, 'data-note': task.noteId, 'aria-label': this.t('header.menu') },
    })
    menu.append(svg(icons.more, 15))
    fill(row, [check, text, badges, menu])
    return row
  }

  // --------------------------------------------------------------- trash ---

  private renderTrash(): void {
    const deleted = this.store.db.notes
      .filter((note) => note.deletedAt !== null)
      .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
    const container = el('div', { class: 'sn-trash' })
    const head = el('div', { class: 'sn-trash-head' }, [
      el('div', { class: 'sn-trash-titles' }, [
        el('h2', { class: 'sn-tasks-title', text: this.t('nav.trash') }),
        el('span', { class: 'sn-tasks-count', text: String(deleted.length) }),
      ]),
      deleted.length
        ? (() => {
            const button = el('button', { class: 'sn-btn sn-btn-ghost sn-danger-text', attrs: { type: 'button', 'data-act': 'empty-trash' } })
            fill(button, [svg(icons.trash, 13), el('span', { text: this.t('trash.emptyTrash') })])
            return button
          })()
        : null,
    ])
    container.append(head)
    if (deleted.length === 0) {
      container.append(this.emptyState(icons.trash, this.t('trash.empty')))
    } else {
      for (const note of deleted) {
        const category = this.store.db.categories.find((entry) => entry.id === note.categoryId)
        const card = el('article', { class: 'sn-card sn-card-trash' })
        const top = el('div', { class: 'sn-card-top' }, [
          el('span', { class: `sn-dot sn-color-${category?.color ?? 'slate'}` }),
          el('span', { class: 'sn-card-cat', text: category ? categoryLabel(category, this.t) : '' }),
          el('span', { class: 'sn-card-time', text: note.deletedAt ? shortDate(note.deletedAt, this.lang) : '' }),
        ])
        const title = el('h3', { class: 'sn-card-title', text: note.title.trim() || notePreview(note.body, 60) || this.t('notes.untitled') })
        const actions = el('div', { class: 'sn-trash-actions' })
        const restore = el('button', { class: 'sn-btn sn-btn-small', attrs: { type: 'button', 'data-act': 'restore', 'data-id': note.id } })
        fill(restore, [svg(icons.restore, 12), el('span', { text: this.t('note.restore') })])
        const forget = el('button', { class: 'sn-btn sn-btn-small sn-danger-text', attrs: { type: 'button', 'data-act': 'delete-forever', 'data-id': note.id } })
        fill(forget, [svg(icons.trash, 12), el('span', { text: this.t('note.deleteForever') })])
        fill(actions, [restore, forget])
        fill(card, [top, title, actions])
        container.append(card)
      }
    }
    fill(this.ui.main, [container])
  }

  // ------------------------------------------------------------- actions ---

  private onClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null
    const trigger = target?.closest<HTMLElement>('[data-act]')
    if (!trigger) return
    const act = trigger.dataset.act
    if (act === 'open-note') {
      event.preventDefault()
      this.openNote(trigger.dataset.id ?? '')
      return
    }
    if (act === 'card-menu') {
      event.preventDefault()
      event.stopPropagation()
      const id = trigger.dataset.id ?? ''
      const note = this.store.getNote(id)
      if (note) this.menus.open(trigger, this.noteMenuItems(note))
      return
    }
    switch (act) {
      case 'new':
        this.createNote()
        break
      case 'quick-submit':
        break
      case 'search':
        this.searchOpen = !this.searchOpen
        if (this.searchOpen) {
          this.updateChrome()
          requestAnimationFrame(() => this.ui.searchInput.focus())
        } else {
          this.closeSearch()
        }
        break
      case 'clear-search':
        this.closeSearch()
        break
      case 'settings':
        this.openSettings()
        break
      case 'menu':
        this.menus.open(trigger, this.headerMenuItems())
        break
      case 'tab-notes':
        this.leaveNote()
        this.render()
        break
      case 'tab-tasks':
        this.leaveNote()
        this.view = 'tasks'
        this.render()
        break
      case 'filter':
        this.filter = (trigger.dataset.filter as NoteFilter) ?? 'all'
        this.view = 'browse'
        this.render()
        break
      case 'trash':
        this.leaveNote()
        this.view = 'trash'
        this.render()
        break
      case 'manage-categories':
        this.openCategoryManager()
        break
      case 'back':
        this.leaveNote()
        this.render()
        break
      case 'pin': {
        if (!this.activeNoteId) break
        this.store.togglePin(this.activeNoteId)
        break
      }
      case 'note-menu': {
        const note = this.activeNoteId ? this.store.getNote(this.activeNoteId) : undefined
        if (note) this.menus.open(trigger, this.noteMenuItems(note))
        break
      }
      case 'note-category': {
        const note = this.activeNoteId ? this.store.getNote(this.activeNoteId) : undefined
        if (note) this.menus.open(trigger, this.categoryMenuItems(note))
        break
      }
      case 'add-tag':
        void this.addTag()
        break
      case 'remove-tag':
        if (this.activeNoteId && trigger.dataset.tag) {
          const note = this.store.getNote(this.activeNoteId)
          if (note) this.store.updateNote(note.id, { tagIds: note.tagIds.filter((id) => id !== trigger.dataset.tag) })
        }
        break
      case 'format': {
        const cmd = trigger.dataset.cmd as FormatAction | undefined
        if (cmd && this.editor) this.editor.format(cmd)
        break
      }
      case 'highlight':
        this.editor?.toggleHighlight()
        break
      case 'toggle-code':
        this.editor?.toggleCode()
        break
      case 'checklist':
        this.editor?.checklist()
        break
      case 'divider':
        this.editor?.divider()
        break
      case 'undo':
        this.editor?.undo()
        break
      case 'redo':
        this.editor?.redo()
        break
      case 'link':
        void this.insertLink()
        break
      case 'slash':
        this.runSlash(trigger.dataset.slash ?? '')
        break
      case 'task-filter':
        this.taskFilter = (trigger.dataset.filter as TaskFilter) ?? 'all'
        this.render()
        break
      case 'toggle-completed':
        this.store.patchSettings({ showCompleted: !this.store.db.settings.showCompleted })
        break
      case 'toggle-task': {
        const noteId = trigger.dataset.note ?? ''
        const taskId = trigger.dataset.task ?? ''
        const note = this.store.getNote(noteId)
        if (!note) break
        const task = collectTasks(this.store.db).find((entry) => entry.id === taskId && entry.noteId === noteId)
        if (!task) break
        this.store.updateNote(noteId, { body: mutateTaskInNote(note, taskId, { checked: !task.checked }) })
        break
      }
      case 'open-task-note':
        this.openNote(trigger.dataset.id ?? '')
        break
      case 'task-menu': {
        const noteId = trigger.dataset.note ?? ''
        const taskId = trigger.dataset.task ?? ''
        const task = collectTasks(this.store.db).find((entry) => entry.id === taskId && entry.noteId === noteId)
        if (task) this.menus.open(trigger, this.taskMenuItems(task))
        break
      }
      case 'send-tasks':
        void this.sendUnfinishedTasks()
        break
      case 'restore':
        this.store.restoreNote(trigger.dataset.id ?? '')
        this.toast.show(this.t('toast.noteRestored'))
        break
      case 'delete-forever':
        void this.deleteForever(trigger.dataset.id ?? '')
        break
      case 'empty-trash':
        void this.emptyTrash()
        break
      default:
        break
    }
  }

  private onKeydown(event: KeyboardEvent): void {
    const mod = event.metaKey || event.ctrlKey
    if (mod && event.key.toLowerCase() === 'n') {
      event.preventDefault()
      this.createNote()
      return
    }
    if (mod && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      this.searchOpen = true
      this.updateChrome()
      this.ui.searchInput.focus()
      return
    }
    if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void this.store.flush()
      return
    }
    if (event.key === 'Escape' && this.searchOpen && !this.slashEl) {
      this.closeSearch()
    }
  }

  private leaveNote(): void {
    if (this.view === 'note') {
      this.activeNoteId = null
      this.teardownEditor()
    }
    if (this.view !== 'trash') this.view = 'browse'
  }

  private teardownEditor(): void {
    this.editor = null
    this.titleEl = null
    this.metaEl = null
    this.footerStatusEl = null
    this.footerProgressEl = null
    this.hideSlash()
  }

  private closeSearch(): void {
    this.searchOpen = false
    this.query = ''
    this.ui.searchInput.value = ''
    this.updateChrome()
    if (this.view === 'browse') this.render()
  }

  private createNote(partial: Partial<Note> = {}): void {
    const note = this.store.createNote({
      categoryId: this.defaultCategoryId(),
      project: this.projectForNewNote(),
      ...partial,
    })
    this.openNote(note.id)
    this.toast.show(this.t('toast.noteCreated'))
  }

  private defaultCategoryId(): string {
    if (this.filter !== 'all' && this.filter !== 'pinned' && this.filter !== 'project' && this.filter !== 'global' && this.filter !== 'trash') {
      if (this.store.db.categories.some((category) => category.id === this.filter)) return this.filter
    }
    return this.store.db.settings.defaultCategoryId
  }

  private projectForNewNote(): string | null {
    if (this.filter === 'global') return null
    return this.project?.name ?? null
  }

  private sortedCategories(): Category[] {
    return [...this.store.db.categories].sort((a, b) => a.order - b.order)
  }

  // ---------------------------------------------------------------- menus ---

  private noteMenuItems(note: Note): Array<MenuItem | 'divider'> {
    const items: Array<MenuItem | 'divider'> = [
      { label: note.pinned ? this.t('note.unpin') : this.t('note.pin'), icon: note.pinned ? 'unpin' : 'pin', onSelect: () => this.store.togglePin(note.id) },
      { label: this.t('note.duplicate'), icon: 'copy', onSelect: () => {
        const copy = this.store.duplicateNote(note.id)
        if (copy) {
          this.toast.show(this.t('toast.noteDuplicated'))
          this.openNote(copy.id)
        }
      } },
      { label: this.t('note.moveTo'), icon: 'folder', onSelect: () => this.pickCategory(note) },
      { label: this.t('note.addTag'), icon: 'tag', onSelect: () => { this.openNote(note.id); void this.addTag() } },
      'divider',
      { label: this.t('note.copyPrompt'), icon: 'send', onSelect: () => void this.copyNotePrompt(note) },
      { label: this.t('note.copyMarkdown'), icon: 'copy', onSelect: () => void this.copyNoteMarkdown(note) },
      { label: this.t('note.exportNote'), icon: 'download', onSelect: () => this.exportNoteFile(note) },
    ]
    if (this.store.db.settings.aiAccess) {
      items.push({ label: this.t('note.sendToChat'), icon: 'sparkle', onSelect: () => void this.sendToChat(noteAsPrompt(note), { kind: 'note', title: note.title }) })
    }
    if (this.project) {
      items.push('divider', {
        label: note.project === this.project.name ? this.t('note.clearProject') : this.t('note.setProject'),
        icon: 'folder',
        onSelect: () => this.store.updateNote(note.id, { project: note.project === this.project?.name ? null : this.project?.name ?? null }),
      })
    }
    items.push('divider', { label: this.t('note.delete'), icon: 'trash', danger: true, onSelect: () => this.trashNote(note.id) })
    return items
  }

  private headerMenuItems(): Array<MenuItem | 'divider'> {
    return [
      { label: this.t('header.newNote'), icon: 'plus', onSelect: () => this.createNote() },
      { label: this.t('notes.quickPlaceholder'), icon: 'note', onSelect: () => void this.newNoteFromClipboard() },
      'divider',
      { label: this.t('nav.addCategory'), icon: 'folder', onSelect: () => this.openCategoryManager() },
      { label: this.t('settings.title'), icon: 'settings', onSelect: () => this.openSettings() },
    ]
  }

  private categoryMenuItems(note: Note): MenuItem[] {
    return this.sortedCategories().map((category) => ({
      label: categoryLabel(category, this.t),
      icon: 'folder',
      checked: note.categoryId === category.id,
      onSelect: () => this.store.moveNote(note.id, category.id),
    }))
  }

  private taskMenuItems(task: TaskItem): Array<MenuItem | 'divider'> {
    const items: Array<MenuItem | 'divider'> = [
      { label: this.t('tasks.setDue'), icon: 'calendar', hint: task.dueRaw ?? this.t('tasks.noDue'), onSelect: () => void this.pickDue(task) },
      { label: this.t('tasks.setPriority'), icon: 'flag', hint: task.priority ? this.t(`tasks.priority.${task.priority}`) : this.t('tasks.priority.none'), onSelect: () => this.pickPriority(task) },
      'divider',
      { label: this.t('tasks.openNote'), icon: 'note', onSelect: () => this.openNote(task.noteId) },
    ]
    return items
  }

  private pickCategory(note: Note): void {
    const anchor = this.ui.main.querySelector<HTMLElement>('[data-act="note-menu"]') ?? this.ui.main
    this.menus.open(anchor, this.categoryMenuItems(note))
  }

  private pickPriority(task: TaskItem): void {
    const anchor = this.ui.main.querySelector<HTMLElement>(`[data-act="task-menu"][data-task="${CSS.escape(task.id)}"]`) ?? this.ui.main
    this.menus.open(anchor, [
      { label: this.t('tasks.priority.high'), checked: task.priority === 'high', onSelect: () => this.setTaskPriority(task, 'high') },
      { label: this.t('tasks.priority.medium'), checked: task.priority === 'medium', onSelect: () => this.setTaskPriority(task, 'medium') },
      { label: this.t('tasks.priority.low'), checked: task.priority === 'low', onSelect: () => this.setTaskPriority(task, 'low') },
      'divider',
      { label: this.t('tasks.priority.none'), checked: !task.priority, onSelect: () => this.setTaskPriority(task, null) },
    ])
  }

  private setTaskPriority(task: TaskItem, priority: Priority | null): void {
    const note = this.store.getNote(task.noteId)
    if (!note) return
    this.store.updateNote(task.noteId, { body: mutateTaskInNote(note, task.id, { priority }) })
  }

  private async pickDue(task: TaskItem): Promise<void> {
    const handle = this.modal.open({ title: this.t('tasks.setDue'), className: 'sn-modal-small' })
    const input = el('input', { class: 'sn-input', attrs: { type: 'date', value: toDateInput(task.due ?? new Date()) } })
    const clear = el('button', { class: 'sn-btn', text: this.t('tasks.noDue'), attrs: { type: 'button' } })
    const save = el('button', { class: 'sn-btn sn-btn-primary', text: this.t('dialog.save'), attrs: { type: 'button' } })
    const actions = el('div', { class: 'sn-modal-actions' })
    fill(actions, [clear, el('span', { class: 'sn-footer-spacer' }), save])
    fill(handle.body, [el('label', { class: 'sn-field' }, [input]), actions])
    clear.addEventListener('click', () => {
      this.applyDue(task, null)
      handle.close()
    })
    save.addEventListener('click', () => {
      this.applyDue(task, input.value || null)
      handle.close()
    })
    requestAnimationFrame(() => input.focus())
  }

  private applyDue(task: TaskItem, due: string | null): void {
    const note = this.store.getNote(task.noteId)
    if (!note) return
    this.store.updateNote(task.noteId, { body: mutateTaskInNote(note, task.id, { due }) })
  }

  // -------------------------------------------------------------- editing ---

  private async insertLink(): Promise<void> {
    if (!this.editor) return
    const selection = window.getSelection()?.toString() ?? ''
    const href = await askText(this.modal, this.t, {
      title: this.t('toolbar.link'),
      label: this.t('toolbar.linkPrompt'),
      value: 'https://',
      confirmLabel: this.t('dialog.confirm'),
    })
    if (typeof href !== 'string' || !href.trim() || href === 'https://') return
    if (selection) {
      this.editor.link(href.trim())
    } else {
      const label = escapeHtml(href.trim())
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${escapeHtml(href.trim())}" target="_blank" rel="noopener noreferrer">${label}</a>&nbsp;`,
      )
    }
  }

  // -------------------------------------------------------------- slash ---

  private buildSlashEntries(): SlashEntry[] {
    return [
      { id: 'h1', icon: 'h1', label: this.t('slash.heading1'), html: `<h1>${NEWLINE}</h1>` },
      { id: 'h2', icon: 'h2', label: this.t('slash.heading2'), html: `<h2>${NEWLINE}</h2>` },
      { id: 'h3', icon: 'h3', label: this.t('slash.heading3'), html: `<h3>${NEWLINE}</h3>` },
      { id: 'bullet', icon: 'bullet', label: this.t('slash.bulletList'), html: `<ul><li>${NEWLINE}</li></ul>` },
      { id: 'numbered', icon: 'numbered', label: this.t('slash.numberedList'), html: `<ol><li>${NEWLINE}</li></ol>` },
      { id: 'checklist', icon: 'checklist', label: this.t('slash.checklist'), html: `<ul><li data-checked="false" data-task-id="${uid('t_')}">${NEWLINE}</li></ul>` },
      { id: 'quote', icon: 'quote', label: this.t('slash.quote'), html: `<blockquote>${NEWLINE}</blockquote>` },
      { id: 'code', icon: 'code', label: this.t('slash.codeBlock'), html: `<pre>${NEWLINE}</pre>` },
      { id: 'divider', icon: 'divider', label: this.t('slash.divider'), html: '<hr>' },
      { id: 'link', icon: 'link', label: this.t('slash.link'), run: () => void this.insertLink() },
    ]
  }

  private showSlash(state: SlashState | null): void {
    if (!state) {
      this.hideSlash()
      return
    }
    this.slashEntries = this.buildSlashEntries()
    const query = state.query.trim().toLowerCase()
    const entries = this.slashEntries.filter((entry) => !query || entry.label.toLowerCase().includes(query) || entry.id.includes(query))
    this.slashEntries = entries
    this.slashIndex = 0
    if (!this.slashEl) {
      const menu = el('div', { class: 'sn-slash', attrs: { role: 'listbox' } })
      menu.addEventListener('mousedown', (event) => event.preventDefault())
      this.ui.layer.append(menu)
      this.slashEl = menu
    }
    const menu = this.slashEl
    if (entries.length === 0) {
      fill(menu, [el('div', { class: 'sn-slash-title', text: this.t('slash.title') }), el('div', { class: 'sn-slash-empty', text: this.t('slash.empty') })])
    } else {
      const list = el('div', { class: 'sn-slash-list' })
      entries.forEach((entry, index) => {
        const item = el('button', {
          class: `sn-slash-item${index === 0 ? ' is-active' : ''}`,
          attrs: { type: 'button', 'data-act': 'slash', 'data-slash': entry.id },
        })
        fill(item, [svg(icons[entry.icon], 15), el('span', { text: entry.label })])
        list.append(item)
      })
      fill(menu, [el('div', { class: 'sn-slash-title', text: this.t('slash.title') }), list, el('div', { class: 'sn-slash-hint', text: this.t('slash.hint') })])
    }
    const rect = state.rect
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 240))}px`
    menu.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 280)}px`
  }

  private onSlashKey(key: string): boolean {
    if (!this.slashEl) return false
    const items = Array.from(this.slashEl.querySelectorAll<HTMLElement>('.sn-slash-item'))
    if (items.length === 0) return false
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      this.slashIndex = (this.slashIndex + (key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
      items.forEach((item, index) => item.classList.toggle('is-active', index === this.slashIndex))
      items[this.slashIndex]?.scrollIntoView({ block: 'nearest' })
      return true
    }
    if (key === 'Enter') {
      const entry = this.slashEntries[this.slashIndex]
      if (entry) this.runSlash(entry.id)
      return true
    }
    return false
  }

  private runSlash(id: string): void {
    const entry = this.slashEntries.find((item) => item.id === id)
    this.hideSlash()
    if (!entry) return
    if (entry.run) {
      entry.run()
      return
    }
    if (entry.html) {
      this.editor?.insertSlashCommand(entry.html)
      this.editor?.focus()
    }
  }

  private hideSlash(): void {
    this.slashEl?.remove()
    this.slashEl = null
    this.slashEntries = []
  }

  // ------------------------------------------------------------- AI/notes ---

  private async copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      const area = el('textarea', { class: 'sn-clipboard-fallback' })
      area.value = text
      document.body.append(area)
      area.select()
      const ok = document.execCommand('copy')
      area.remove()
      return ok
    }
  }

  private async copyNotePrompt(note: Note): Promise<void> {
    const ok = await this.copyText(noteAsPrompt(note))
    this.toast.show(ok ? this.t('toast.copied') : this.t('toast.sendUnavailable'), ok ? 'info' : 'error')
  }

  private async copyNoteMarkdown(note: Note): Promise<void> {
    const ok = await this.copyText(noteToMarkdown(note, this.store.db, this.t))
    this.toast.show(ok ? this.t('toast.copied') : this.t('toast.sendUnavailable'), ok ? 'info' : 'error')
  }

  private async sendToChat(text: string, meta: SendToChatMeta): Promise<void> {
    if (!this.host.sendToChat) {
      const ok = await this.copyText(text)
      this.toast.show(ok ? this.t('toast.copied') : this.t('toast.sendUnavailable'), ok ? 'info' : 'error')
      return
    }
    if (!this.store.db.settings.aiAccess) {
      const ok = await this.copyText(text)
      this.toast.show(ok ? this.t('toast.copied') : this.t('toast.sendUnavailable'), ok ? 'info' : 'error')
      return
    }
    const result = await this.host.sendToChat(text, meta)
    if (result === 'sent') this.toast.show(this.t('toast.sentToChat'))
    else if (result === 'copied') this.toast.show(this.t('toast.copied'))
    else this.toast.show(this.t('toast.sendUnavailable'), 'error')
  }

  private async sendUnfinishedTasks(): Promise<void> {
    const tasks = collectTasks(this.store.db)
    if (tasks.filter((task) => !task.checked).length === 0) {
      this.toast.show(this.t('tasks.empty'))
      return
    }
    const prompt = unfinishedPrompt(tasks, this.lang, this.t('tasks.promptTitle'))
    if (!this.store.db.settings.aiAccess || !this.host.sendToChat) {
      const ok = await this.copyText(prompt)
      this.toast.show(ok ? this.t('toast.taskPromptCopied') : this.t('toast.sendUnavailable'), ok ? 'info' : 'error')
      return
    }
    const result = await this.host.sendToChat(prompt, { kind: 'tasks', title: this.t('tasks.promptTitle') })
    if (result === 'sent') this.toast.show(this.t('toast.sentToChat'))
    else if (result === 'copied') this.toast.show(this.t('toast.taskPromptCopied'))
    else this.toast.show(this.t('toast.sendUnavailable'), 'error')
  }

  private async newNoteFromClipboard(): Promise<void> {
    let text = ''
    try {
      text = await navigator.clipboard.readText()
    } catch {
      text = ''
    }
    if (!text.trim()) {
      text = await this.askPastedText()
      if (!text.trim()) return
    }
    const note = this.store.createNote({
      title: '',
      body: markdownToHtml(text.replace(/\r\n/g, '\n')),
      categoryId: this.defaultCategoryId(),
      project: this.projectForNewNote(),
    })
    this.openNote(note.id)
    this.toast.show(this.t('toast.noteCreated'))
  }

  private askPastedText(): Promise<string> {
    return new Promise((resolve) => {
      const handle = this.modal.open({ title: this.t('header.newNote'), className: 'sn-modal-small', onClose: () => resolve('') })
      const area = el('textarea', { class: 'sn-textarea', attrs: { rows: '8', placeholder: this.t('note.bodyPlaceholder') } })
      const actions = el('div', { class: 'sn-modal-actions' })
      const cancel = el('button', { class: 'sn-btn', text: this.t('dialog.cancel'), attrs: { type: 'button' } })
      const confirm = el('button', { class: 'sn-btn sn-btn-primary', text: this.t('dialog.save'), attrs: { type: 'button' } })
      cancel.addEventListener('click', () => {
        handle.close()
        resolve('')
      })
      confirm.addEventListener('click', () => {
        handle.close()
        resolve(area.value)
      })
      fill(actions, [cancel, confirm])
      fill(handle.body, [area, actions])
      requestAnimationFrame(() => area.focus())
    })
  }

  private exportNoteFile(note: Note): void {
    const slug = (note.title || 'note').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'note'
    downloadText(`${slug}.json`, exportNoteJson(note), 'application/json')
  }

  // ---------------------------------------------------------- categories ---

  private async addTag(): Promise<void> {
    if (!this.activeNoteId) return
    const note = this.store.getNote(this.activeNoteId)
    if (!note) return
    const result = await askNameColor(this.modal, this.t, {
      title: this.t('note.newTag'),
      label: this.t('dialog.tagName'),
      confirmLabel: this.t('dialog.save'),
    })
    if (!result) return
    const tag = this.store.addTag(result.name, result.color)
    this.store.updateNote(note.id, { tagIds: [...new Set([...note.tagIds, tag.id])] })
  }

  private openCategoryManager(): void {
    const handle = this.modal.open({ title: this.t('nav.categories'), className: 'sn-modal-medium' })
    const draw = (): void => {
      const list = el('div', { class: 'sn-cat-list' })
      for (const category of this.sortedCategories()) {
        const count = this.store.db.notes.filter((note) => note.deletedAt === null && note.categoryId === category.id).length
        const row = el('div', { class: 'sn-cat-row' })
        const color = el('button', { class: `sn-cat-color sn-color-${category.color}`, title: this.t('dialog.color'), attrs: { type: 'button' } })
        color.addEventListener('click', (event) => {
          this.menus.open(color, NOTE_COLORS.map((value) => ({
            label: value,
            checked: value === category.color,
            onSelect: () => {
              this.store.recolorCategory(category.id, value)
              draw()
            },
          })))
          event.stopPropagation()
        })
        const name = el('button', { class: 'sn-cat-name', text: categoryLabel(category, this.t), attrs: { type: 'button' } })
        name.addEventListener('click', async () => {
          const value = await askText(this.modal, this.t, {
            title: this.t('dialog.rename'),
            label: this.t('dialog.categoryName'),
            value: categoryLabel(category, this.t),
            confirmLabel: this.t('dialog.save'),
          })
          if (typeof value === 'string' && value.trim()) {
            this.store.renameCategory(category.id, value.trim())
            draw()
          }
        })
        const meta = el('span', { class: 'sn-cat-count', text: String(count) })
        const remove = this.iconButton(icons.trash, this.t('dialog.delete'), 'cat-delete')
        remove.addEventListener('click', async () => {
          const ok = await confirmDialog(this.modal, this.t, this.t('dialog.deleteCategoryBody'), this.t('dialog.delete'))
          if (!ok) return
          this.store.deleteCategory(category.id)
          draw()
        })
        fill(row, [color, name, meta])
        if (!isBuiltinCategory(category)) row.append(remove)
        list.append(row)
      }
      fill(handle.body, [list])
      const addButton = el('button', { class: 'sn-btn sn-btn-ghost sn-add-category', attrs: { type: 'button' } })
      fill(addButton, [svg(icons.plus, 13), el('span', { text: this.t('nav.addCategory') })])
      addButton.addEventListener('click', async () => {
        const result = await askNameColor(this.modal, this.t, {
          title: this.t('nav.addCategory'),
          label: this.t('dialog.categoryName'),
          initialColor: NOTE_COLORS[this.store.db.categories.length % NOTE_COLORS.length],
          confirmLabel: this.t('dialog.save'),
        })
        if (!result) return
        this.store.addCategory(result.name, result.color)
        draw()
      })
      handle.body.append(addButton)
      const done = el('button', { class: 'sn-btn sn-btn-primary sn-modal-done', text: this.t('settings.close'), attrs: { type: 'button' } })
      done.addEventListener('click', () => handle.close())
      handle.body.append(done)
    }
    draw()
  }

  // -------------------------------------------------------------- settings ---

  private openSettings(): void {
    const handle = this.modal.open({ title: this.t('settings.title'), className: 'sn-modal-medium' })
    const draw = (): void => {
      const db = this.store.db
      const content = el('div', { class: 'sn-settings' })

      const section = (title: string): HTMLElement => {
        const group = el('section', { class: 'sn-set-section' })
        group.append(el('h3', { class: 'sn-set-title', text: title }))
        return group
      }

      // Language -----------------------------------------------------------
      const langSection = section(this.t('settings.language'))
      const langRow = el('div', { class: 'sn-segment' })
      for (const value of ['en', 'zh'] as Language[]) {
        const button = el('button', {
          class: `sn-segment-item${db.settings.language === value ? ' is-active' : ''}`,
          text: this.t(`settings.language.${value}`),
          attrs: { type: 'button' },
        })
        button.addEventListener('click', () => {
          this.changeLanguage(value)
          draw()
        })
        langRow.append(button)
      }
      langSection.append(langRow)

      // Display ------------------------------------------------------------
      const displaySection = section(this.t('settings.showCompleted'))
      displaySection.append(this.toggleRow(this.t('settings.showCompleted'), db.settings.showCompleted, (next) => {
        this.store.patchSettings({ showCompleted: next })
        draw()
      }))
      const defaultRow = el('label', { class: 'sn-set-row' }, [el('span', { text: this.t('settings.defaultCategory') })])
      const select = el('select', { class: 'sn-select' }) as HTMLSelectElement
      for (const category of this.sortedCategories()) {
        const option = el('option', { text: categoryLabel(category, this.t), attrs: { value: category.id } })
        if (category.id === db.settings.defaultCategoryId) option.setAttribute('selected', 'selected')
        select.append(option)
      }
      select.addEventListener('change', () => this.store.patchSettings({ defaultCategoryId: select.value }))
      defaultRow.append(select)
      displaySection.append(defaultRow)

      // AI ------------------------------------------------------------------
      const aiSection = section(this.t('settings.aiAccess'))
      aiSection.append(this.toggleRow(this.t('settings.aiAccess'), db.settings.aiAccess, (next) => {
        this.store.patchSettings({ aiAccess: next })
        draw()
      }))
      aiSection.append(el('p', { class: 'sn-set-hint', text: this.t('settings.aiAccessHint') }))

      // Data ---------------------------------------------------------------
      const dataSection = section(this.t('settings.data'))
      const dataRow = el('div', { class: 'sn-set-actions' })
      const exportButton = el('button', { class: 'sn-btn sn-btn-small', attrs: { type: 'button' } })
      fill(exportButton, [svg(icons.download, 13), el('span', { text: this.t('settings.exportJson') })])
      exportButton.addEventListener('click', () => {
        downloadText(`sidenote-${new Date().toISOString().slice(0, 10)}.json`, exportJson(db), 'application/json')
        this.toast.show(this.t('toast.exported'))
      })
      const mdButton = el('button', { class: 'sn-btn sn-btn-small', attrs: { type: 'button' } })
      fill(mdButton, [svg(icons.download, 13), el('span', { text: this.t('settings.exportMarkdown') })])
      mdButton.addEventListener('click', () => {
        downloadText(`sidenote-${new Date().toISOString().slice(0, 10)}.md`, exportMarkdown(db, this.t), 'text/markdown')
        this.toast.show(this.t('toast.exported'))
      })
      const importButton = el('button', { class: 'sn-btn sn-btn-small', attrs: { type: 'button' } })
      fill(importButton, [svg(icons.upload, 13), el('span', { text: this.t('settings.import') })])
      importButton.addEventListener('click', () => void this.importFile(handle))
      fill(dataRow, [exportButton, mdButton, importButton])
      dataSection.append(dataRow, el('p', { class: 'sn-set-hint', text: this.t('settings.importHint') }))

      // Backup -------------------------------------------------------------
      const backupSection = section(this.t('settings.storage'))
      backupSection.append(el('p', { class: 'sn-set-hint', text: this.t('settings.storageLocal') }))
      const backupRow = el('div', { class: 'sn-set-actions' })
      const backupButton = el('button', { class: 'sn-btn sn-btn-small', attrs: { type: 'button' } })
      fill(backupButton, [svg(icons.archive, 13), el('span', { text: this.t('settings.backup') })])
      backupButton.addEventListener('click', () => void this.backupNow())
      const restoreButton = el('button', { class: 'sn-btn sn-btn-small', attrs: { type: 'button' } })
      fill(restoreButton, [svg(icons.restore, 13), el('span', { text: this.t('settings.restore') })])
      restoreButton.addEventListener('click', () => void this.restoreBackup())
      fill(backupRow, [backupButton, restoreButton])
      backupSection.append(backupRow)

      // About --------------------------------------------------------------
      const about = section(this.t('settings.about'))
      about.append(
        el('p', { class: 'sn-set-hint', text: `${this.t('app.name')} ${APP_VERSION}${this.host.hostLabel ? ` · ${this.host.hostLabel}` : ''}` }),
        el('p', { class: 'sn-set-hint', text: this.t('settings.aboutText') }),
      )

      const footer = el('div', { class: 'sn-set-footer' })
      const done = el('button', { class: 'sn-btn sn-btn-primary', text: this.t('settings.close'), attrs: { type: 'button' } })
      done.addEventListener('click', () => handle.close())
      footer.append(done)

      fill(content, [langSection, displaySection, aiSection, dataSection, backupSection, about, footer])
      fill(handle.body, [content])
    }
    draw()
  }

  private toggleRow(label: string, value: boolean, onChange: (next: boolean) => void): HTMLElement {
    const row = el('div', { class: 'sn-set-row' })
    const button = el('button', {
      class: `sn-switch${value ? ' is-on' : ''}`,
      attrs: { type: 'button', role: 'switch', 'aria-checked': String(value) },
    })
    button.append(el('span', { class: 'sn-switch-thumb' }))
    button.addEventListener('click', () => onChange(!value))
    row.append(el('span', { text: label }), button)
    return row
  }

  private changeLanguage(language: Language): void {
    this.lang = language
    this.t = createTranslator(language)
    storeLanguage(language)
    this.store.patchSettings({ language })
    this.updateChrome()
  }

  private async importFile(handle: { close: () => void }): Promise<void> {
    const file = await pickTextFile()
    if (!file) return
    const result = importText(file.text, file.name)
    if (result.notes.length === 0) {
      this.toast.show(this.t('toast.importFailed'), 'error')
      return
    }
    this.store.mutate((db) => {
      mergeImport(db, result)
    })
    this.migrateTaskIds()
    await this.store.flush()
    this.toast.show(this.t('toast.imported'))
    handle.close()
    this.render()
  }

  private async backupNow(): Promise<void> {
    const adapter = this.store.adapter
    if (!adapter.writeBackup) {
      this.toast.show(this.t('toast.exported'))
      return
    }
    await adapter.writeBackup(JSON.stringify(this.store.db))
    this.toast.show(this.t('settings.backupDone'))
  }

  private async restoreBackup(): Promise<void> {
    const adapter = this.store.adapter
    const raw = adapter.readBackup ? await adapter.readBackup() : null
    if (!raw) {
      this.toast.show(this.t('settings.noBackup'), 'error')
      return
    }
    const ok = await confirmDialog(this.modal, this.t, this.t('settings.restore'), this.t('dialog.confirm'))
    if (!ok) return
    const parsed = JSON.parse(raw) as Database
    const restored = { ...createDefaultDatabase(this.lang), ...parsed }
    this.store.replaceDatabase(restored)
    this.migrateTaskIds()
    await this.store.flush()
    this.toast.show(this.t('settings.restoreDone'))
    this.render()
  }

  private trashNote(id: string): void {
    this.store.trashNote(id)
    this.toast.show(this.t('toast.noteDeleted'))
    if (this.view === 'note' && this.activeNoteId === id) {
      this.leaveNote()
      this.render()
    }
  }

  private async deleteForever(id: string): Promise<void> {
    const ok = await confirmDialog(this.modal, this.t, this.t('confirm.deleteForever'), this.t('note.deleteForever'))
    if (!ok) return
    this.store.deleteForever(id)
  }

  private async emptyTrash(): Promise<void> {
    const ok = await confirmDialog(this.modal, this.t, this.t('trash.emptyConfirm'), this.t('trash.emptyTrash'))
    if (!ok) return
    this.store.emptyTrash()
  }

  // -------------------------------------------------------------- reorder ---

  private bindDragReorder(section: HTMLElement, notes: Note[]): void {
    let dragged: HTMLElement | null = null
    const cards = () => Array.from(section.querySelectorAll<HTMLElement>('.sn-card'))
    section.addEventListener('dragstart', (event) => {
      const card = (event.target as Element | null)?.closest<HTMLElement>('.sn-card')
      if (!card) return
      dragged = card
      card.classList.add('is-dragging')
      event.dataTransfer?.setData('text/plain', card.dataset.id ?? '')
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
    })
    section.addEventListener('dragend', () => {
      dragged?.classList.remove('is-dragging')
      dragged = null
      cards().forEach((card) => card.classList.remove('is-drop-before', 'is-drop-after'))
    })
    section.addEventListener('dragover', (event) => {
      if (!dragged) return
      event.preventDefault()
      const card = (event.target as Element | null)?.closest<HTMLElement>('.sn-card')
      cards().forEach((node) => node.classList.remove('is-drop-before', 'is-drop-after'))
      if (!card || card === dragged) return
      const rect = card.getBoundingClientRect()
      const after = event.clientY > rect.top + rect.height / 2
      card.classList.add(after ? 'is-drop-after' : 'is-drop-before')
    })
    section.addEventListener('drop', (event) => {
      if (!dragged) return
      event.preventDefault()
      const card = (event.target as Element | null)?.closest<HTMLElement>('.sn-card')
      const id = dragged.dataset.id
      dragged.classList.remove('is-dragging')
      dragged = null
      if (!card || !id || card.dataset.id === id) return
      const before = card.classList.contains('is-drop-before')
      cards().forEach((node) => node.classList.remove('is-drop-before', 'is-drop-after'))
      const currentIds = notes.map((note) => note.id)
      const targetIndex = currentIds.indexOf(card.dataset.id ?? '')
      if (targetIndex === -1) return
      const without = currentIds.filter((entry) => entry !== id)
      const insertAt = without.indexOf(card.dataset.id ?? '') + (before ? 0 : 1)
      without.splice(insertAt, 0, id)
      this.store.reorderNotes(without)
    })
  }

  // -------------------------------------------------------------- disposal ---

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    void this.store.flush()
    for (const off of this.unsubscribers.splice(0)) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    this.hideSlash()
    this.modal?.dispose()
    this.menus?.dispose()
    this.toast?.dispose()
    this.root.classList.remove('sn-root')
    this.root.replaceChildren()
  }
}

function startOfToday(): number {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
}

/** Small indirection so the toaster is available before `this.ui` exists. */
function awaitableToaster(app: HTMLElement): { show: (text: string, tone?: 'info' | 'error') => void; dispose: () => void } {
  // Imported lazily to keep the class body readable; behaviour is identical.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const layer = el('div', { class: 'sn-toasts', attrs: { role: 'status', 'aria-live': 'polite' } })
  app.append(layer)
  return {
    show: (text: string, tone: 'info' | 'error' = 'info') => {
      const node = el('div', { class: `sn-toast sn-toast-${tone}`, text })
      layer.append(node)
      requestAnimationFrame(() => node.classList.add('is-in'))
      setTimeout(() => {
        node.classList.remove('is-in')
        setTimeout(() => node.remove(), 200)
      }, 2600)
    },
    dispose: () => layer.remove(),
  }
}
