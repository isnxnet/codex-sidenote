import {
  blockAtCaret,
  blockToList,
  convertBlock,
  detectBlockShortcut,
  exitList,
  execCommand,
  insertLink,
  isTaskItem,
  toggleChecklist,
  toggleInline,
  toggleTaskAtEvent,
  type FormatAction,
} from './commands'
import { markdownToHtml, sanitizeHtml, textToHtml } from '../html'

export interface SlashState {
  query: string
  rect: DOMRect
}

export interface EditorOptions {
  onChange: (html: string) => void
  onSlash: (state: SlashState | null) => void
  /** Lets the slash menu claim ArrowUp/ArrowDown/Enter; return true if handled. */
  onSlashKey?: (key: string) => boolean
  onFocusChange?: (focused: boolean) => void
}

export class EditorController {
  readonly root: HTMLElement
  private readonly options: EditorOptions
  private lastHtml = ''
  private slashOpen = false
  private composing = false
  private slashQuery = ''
  private dragBlock: HTMLElement | null = null

  constructor(root: HTMLElement, options: EditorOptions) {
    this.root = root
    this.options = options
    this.root.setAttribute('contenteditable', 'true')
    this.root.setAttribute('spellcheck', 'true')
    this.root.setAttribute('role', 'textbox')
    this.root.setAttribute('aria-multiline', 'true')
    this.root.classList.add('sn-editor-body')
    this.bind()
  }

  private bind(): void {
    this.root.addEventListener('input', () => {
      if (this.composing) return
      this.emitChange()
      this.updateSlash()
    })
    this.root.addEventListener('keydown', (event) => this.onKeyDown(event))
    this.root.addEventListener('paste', (event) => this.onPaste(event))
    this.root.addEventListener('dragstart', (event) => this.onDragStart(event))
    this.root.addEventListener('dragend', () => this.clearDrag())
    this.root.addEventListener('drop', (event) => this.onDrop(event))
    this.root.addEventListener('dragover', (event) => event.preventDefault())
    this.root.addEventListener('click', (event) => {
      const li = isTaskItem(event.target as Node)
      if (li && toggleTaskAtEvent(event, li)) {
        event.preventDefault()
        this.emitChange()
      }
    })
    this.root.addEventListener('blur', () => {
      this.closeSlash()
      this.options.onFocusChange?.(false)
    })
    this.root.addEventListener('focus', () => this.options.onFocusChange?.(true))
    this.root.addEventListener('compositionstart', () => {
      this.composing = true
    })
    this.root.addEventListener('compositionend', () => {
      this.composing = false
      this.emitChange()
    })
  }

  private emitChange(): void {
    const html = sanitizeHtml(this.root.innerHTML)
    if (html === this.lastHtml) return
    this.lastHtml = html
    this.options.onChange(html)
  }

  getHtml(): string {
    return this.root.innerHTML
  }

  setNote(body: string, force = false): void {
    if (!force && document.activeElement === this.root) return
    const html = body || ''
    if (html === this.lastHtml) return
    this.lastHtml = html
    this.root.innerHTML = html
    this.closeSlash()
  }

  focus(): void {
    this.root.focus()
    const range = document.createRange()
    range.selectNodeContents(this.root)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.composing) return
    const mod = event.metaKey || event.ctrlKey

    if (mod && event.key === 'Enter') {
      const li = isTaskItem(window.getSelection()?.anchorNode ?? null)
      if (li) {
        event.preventDefault()
        li.setAttribute('data-checked', li.getAttribute('data-checked') === 'true' ? 'false' : 'true')
        this.emitChange()
        return
      }
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      const li = isTaskItem(window.getSelection()?.anchorNode ?? null)
      if (li) document.execCommand(event.shiftKey ? 'outdent' : 'indent')
      else document.execCommand('insertText', false, '    ')
      this.emitChange()
      return
    }

    if (event.key === ' ' && this.tryBlockShortcut()) {
      event.preventDefault()
      this.emitChange()
      return
    }

    if (event.key === '/' && !this.slashOpen && this.caretInEmptyBlock()) {
      this.slashOpen = true
      this.slashQuery = ''
      window.setTimeout(() => this.updateSlash(), 0)
    } else if (this.slashOpen && event.key === 'Escape') {
      event.preventDefault()
      this.closeSlash()
      return
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0 && sel.getRangeAt(0).collapsed && this.handleListEnter(sel.getRangeAt(0))) {
        event.preventDefault()
        this.emitChange()
        return
      }
    }

    if (this.slashOpen && (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Enter')) {
      if (this.options.onSlashKey?.(event.key)) {
        event.preventDefault()
        if (event.key === 'Enter') this.closeSlash()
        return
      }
    }
  }

  private caretInEmptyBlock(): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const range = sel.getRangeAt(0)
    if (!range.collapsed) return false
    const block = blockAtCaret(this.root)
    if (!block) return false
    return !(block.textContent ?? '').replace(/\u200b/g, '').trim()
  }

  private caretAtEndOfBlock(block: HTMLElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const range = sel.getRangeAt(0)
    const probe = range.cloneRange()
    probe.selectNodeContents(block)
    probe.setStart(range.endContainer, range.endOffset)
    return (probe.toString() || '').replace(/\u200b/g, '').trim() === ''
  }

  /**
   * Enter inside a list continues the list, splits the current item at the
   * caret, exits on an empty top-level item, and outdents an empty nested item.
   */
  private handleListEnter(range: Range): boolean {
    const node = range.startContainer
    const li = (node.nodeType === 1 ? (node as HTMLElement) : node.parentElement)?.closest('li')
    if (!li || !this.root.contains(li)) return false
    if (!this.caretAtEndOfBlock(li) && !this.caretAtStartOfBlock(li)) {
      // Splitting mid-item: move the tail into a fresh sibling item.
      const tail = document.createRange()
      tail.selectNodeContents(li)
      tail.setStart(range.startContainer, range.startOffset)
      const content = tail.extractContents()
      const next = this.newListItem(li)
      if (content.childNodes.length) next.append(content)
      else next.innerHTML = '<br>'
      li.after(next)
      this.caretStart(next)
      return true
    }

    if (this.caretAtEndOfBlock(li)) {
      if (!(li.textContent ?? '').replace(/\u200b/g, '').trim()) {
        if (this.outdentListItem(li)) return true
        exitList(li)
        return true
      }
      const next = this.newListItem(li)
      next.innerHTML = '<br>'
      li.after(next)
      this.caretStart(next)
      return true
    }
    return false
  }

  private caretAtStartOfBlock(block: HTMLElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const range = sel.getRangeAt(0)
    const probe = range.cloneRange()
    probe.selectNodeContents(block)
    probe.setEnd(range.startContainer, range.startOffset)
    return (probe.toString() || '').replace(/\u200b/g, '').trim() === ''
  }

  private newListItem(li: HTMLElement): HTMLElement {
    const next = li.cloneNode(false) as HTMLElement
    if (next.hasAttribute('data-checked')) {
      next.setAttribute('data-checked', 'false')
      next.removeAttribute('data-task-id')
      next.removeAttribute('data-due')
      next.removeAttribute('data-priority')
    }
    return next
  }

  private caretStart(element: HTMLElement): void {
    const sel = window.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
  }

  /** Moves an empty nested item out one level; returns false at the top level. */
  private outdentListItem(li: HTMLElement): boolean {
    const list = li.parentElement
    if (!list || !/^(UL|OL)$/.test(list.tagName)) return false
    const parentLi = list.parentElement?.closest('li')
    if (!parentLi || !this.root.contains(parentLi)) return false
    parentLi.after(li)
    if (list.children.length === 0) list.remove()
    this.caretStart(li)
    return true
  }

  private currentSlashState(): SlashState | null {
    const range = window.getSelection()?.getRangeAt(0)
    if (!range) return null
    return { query: this.slashQuery, rect: range.getBoundingClientRect() }
  }

  /** Handles `#`, `-`, `1.`, `[ ]` typed at the start of an empty block. */
  private tryBlockShortcut(): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    if (!sel.getRangeAt(0).collapsed) return false
    const block = blockAtCaret(this.root)
    if (!block) return false
    const text = (block.textContent ?? '').replace(/\u00a0/g, ' ')
    const shortcut = detectBlockShortcut(text)
    if (!shortcut) return false
    if (block.textContent && text.trim().length > shortcut.consumed.length) return false

    block.innerHTML = '<br>'
    switch (shortcut.type) {
      case 'divider': {
        const hr = document.createElement('hr')
        const p = document.createElement('p')
        p.innerHTML = '<br>'
        block.replaceWith(hr, p)
        const range = document.createRange()
        range.selectNodeContents(p)
        range.collapse(true)
        sel.removeAllRanges()
        sel.addRange(range)
        return true
      }
      case 'h1':
      case 'h2':
      case 'h3':
      case 'quote':
      case 'code': {
        const tag = shortcut.type === 'quote' ? 'blockquote' : shortcut.type === 'code' ? 'pre' : shortcut.type
        convertBlock(block, tag)
        return true
      }
      case 'bullet':
        blockToList(block, false)
        return true
      case 'numbered':
        blockToList(block, true)
        return true
      case 'checklist': {
        const list = document.createElement('ul')
        const li = document.createElement('li')
        li.setAttribute('data-checked', 'false')
        li.setAttribute('data-task-id', '')
        li.innerHTML = '<br>'
        list.appendChild(li)
        block.replaceWith(list)
        const range = document.createRange()
        range.selectNodeContents(li)
        range.collapse(false)
        sel.removeAllRanges()
        sel.addRange(range)
        return true
      }
      default:
        return false
    }
  }

  private updateSlash(): void {
    if (!this.slashOpen) return
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return this.closeSlash()
    const range = sel.getRangeAt(0)
    const block = blockAtCaret(this.root)
    if (!range.collapsed || !block) return this.closeSlash()
    const before = range.cloneRange()
    before.selectNodeContents(block)
    before.setEnd(range.endContainer, range.endOffset)
    const text = before.toString().replace(/\u00a0/g, ' ')
    const match = /^\/?([^\s/]*)$/.exec(text.trim())
    if (!match) return this.closeSlash()
    this.slashQuery = match[1] ?? ''
    this.options.onSlash({ query: this.slashQuery, rect: range.getBoundingClientRect() })
  }

  private closeSlash(): void {
    if (!this.slashOpen) return
    this.slashOpen = false
    this.slashQuery = ''
    this.options.onSlash(null)
  }

  /** Removes the typed `/query` and inserts the chosen command's HTML. */
  insertSlashCommand(html: string): void {
    const sel = window.getSelection()
    const root = this.root
    if (!sel || sel.rangeCount === 0) return
    const block = blockAtCaret(root)
    if (block) {
      const text = (block.textContent ?? '').replace(/\u00a0/g, '')
      if (/^\/[^\s/]*$/.test(text.trim())) {
        const holder = document.createElement('div')
        holder.innerHTML = html
        const replacement = holder.firstElementChild
        if (replacement) {
          block.replaceWith(...Array.from(holder.childNodes))
          const focusTarget = replacement as HTMLElement
          const range = document.createRange()
          const last = focusTarget.lastChild ?? focusTarget
          if (last.nodeType === 1) {
            range.selectNodeContents(last as HTMLElement)
            range.collapse(false)
          } else {
            range.setStart(last, (last.nodeValue ?? '').length)
            range.collapse(true)
          }
          sel.removeAllRanges()
          sel.addRange(range)
          this.closeSlash()
          this.emitChange()
          return
        }
      }
    }
    document.execCommand('insertHTML', false, html)
    this.closeSlash()
    this.emitChange()
  }

  format(action: FormatAction): void {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || !this.root.contains(selection.anchorNode)) this.focus()
    execCommand(action)
    this.emitChange()
  }

  toggleHighlight(): void {
    toggleInline('mark')
    this.emitChange()
  }

  toggleCode(): void {
    toggleInline('code')
    this.emitChange()
  }

  link(href: string): void {
    insertLink(href)
    this.emitChange()
  }

  divider(): void {
    document.execCommand('insertHorizontalRule')
    this.emitChange()
  }

  checklist(): void {
    toggleChecklist()
    this.emitChange()
  }

  undo(): void {
    execCommand('undo')
    this.emitChange()
  }

  redo(): void {
    execCommand('redo')
    this.emitChange()
  }

  private onPaste(event: ClipboardEvent): void {
    const data = event.clipboardData
    if (!data) return
    event.preventDefault()
    const html = data.getData('text/html')
    const text = data.getData('text/plain')
    if (html) {
      document.execCommand('insertHTML', false, sanitizeHtml(html))
    } else if (text) {
      const looksMarkdown =
        /(^|\n)(#{1,3}\s|[-*]\s|\d+[.)]\s|>\s|```)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/.test(text)
      document.execCommand('insertHTML', false, looksMarkdown ? markdownToHtml(text) : textToHtml(text))
    }
    this.emitChange()
  }

  private onDrop(event: DragEvent): void {
    if (this.dragBlock && this.root.contains(this.dragBlock)) {
      event.preventDefault()
      this.moveDraggedBlock(event)
      return
    }
    const text = event.dataTransfer?.getData('text/plain')
    if (!text) return
    event.preventDefault()
    if (/^https?:\/\/\S+$/.test(text.trim())) {
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${text.trim()}" target="_blank" rel="noopener noreferrer">${text.trim()}</a>`,
      )
    } else {
      document.execCommand('insertText', false, text)
    }
    this.emitChange()
  }

  private blockParentOf(node: Node | null): HTMLElement | null {
    let current = node instanceof HTMLElement ? node : node?.parentElement ?? null
    while (current && current.parentElement !== this.root) current = current.parentElement
    return current && current !== this.root ? current : null
  }

  private onDragStart(event: DragEvent): void {
    const candidate = this.blockParentOf(event.target as Node | null)
    if (!candidate) return
    this.dragBlock = candidate
    candidate.classList.add('sn-dragging')
    event.dataTransfer?.setData('text/plain', candidate.textContent ?? '')
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  }

  private clearDrag(): void {
    this.dragBlock?.classList.remove('sn-dragging')
    this.dragBlock = null
  }

  /** Moves the block being dragged before/after the block under the pointer. */
  private moveDraggedBlock(event: DragEvent): void {
    const block = this.dragBlock
    if (!block) return
    const target = this.blockParentOf(event.target as Node | null)
    if (target && target !== block) {
      const rect = target.getBoundingClientRect()
      if (event.clientY > rect.top + rect.height / 2) target.after(block)
      else target.before(block)
    } else if (!target) {
      const rect = this.root.getBoundingClientRect()
      if (event.clientY > rect.top + rect.height / 2) this.root.append(block)
      else this.root.prepend(block)
    } else {
      return
    }
    this.clearDrag()
    this.emitChange()
  }
}
