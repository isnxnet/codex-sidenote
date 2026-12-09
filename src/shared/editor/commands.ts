/**
 * Editor command primitives. The DOM mutations live here so both hosts share
 * identical behaviour; the editor controller only wires events.
 */

export type BlockShortcut =
  | { type: 'h1' | 'h2' | 'h3' | 'bullet' | 'numbered' | 'quote' | 'code' | 'checklist' | 'divider'; consumed: string }

const PREFIXES: Array<{ pattern: RegExp; type: Exclude<BlockShortcut['type'], 'divider'> }> = [
  { pattern: /^###$/, type: 'h3' },
  { pattern: /^##$/, type: 'h2' },
  { pattern: /^#$/, type: 'h1' },
  { pattern: /^[-*+]$/, type: 'bullet' },
  { pattern: /^1\.$/, type: 'numbered' },
  { pattern: /^>$/, type: 'quote' },
  { pattern: /^```$/, type: 'code' },
  { pattern: /^\[\]$/, type: 'checklist' },
  { pattern: /^\[ \]$/, type: 'checklist' },
]

/** Recognises `#`, `-`, `1.`, `[]`… typed at the beginning of an empty block. */
export function detectBlockShortcut(text: string): BlockShortcut | null {
  const trimmed = text.replace(/\u00a0/g, ' ').trimStart()
  if (/^---+$/.test(trimmed)) return { type: 'divider', consumed: trimmed }
  for (const entry of PREFIXES) {
    if (entry.pattern.test(trimmed)) return { type: entry.type, consumed: trimmed }
  }
  return null
}

export const FORMAT_ACTIONS = {
  bold: { command: 'bold' },
  italic: { command: 'italic' },
  underline: { command: 'underline' },
  strike: { command: 'strikeThrough' },
  h1: { command: 'formatBlock', value: 'h1' },
  h2: { command: 'formatBlock', value: 'h2' },
  h3: { command: 'formatBlock', value: 'h3' },
  bullet: { command: 'insertUnorderedList' },
  numbered: { command: 'insertOrderedList' },
  quote: { command: 'formatBlock', value: 'blockquote' },
  code: { command: 'formatBlock', value: 'pre' },
  undo: { command: 'undo' },
  redo: { command: 'redo' },
} as const

export type FormatAction = keyof typeof FORMAT_ACTIONS

export function execCommand(action: FormatAction): void {
  const spec = FORMAT_ACTIONS[action]
  if (!spec) return
  if ('value' in spec) document.execCommand(spec.command, false, spec.value)
  else document.execCommand(spec.command, false)
}

export function selectionRange(): Range | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  return sel.getRangeAt(0)
}

export function selectionInside(root: Node): boolean {
  const range = selectionRange()
  if (!range) return false
  return root.contains(range.commonAncestorContainer)
}

/** Expands a collapsed caret to the word around it, so inline formats work. */
export function expandToWord(range: Range): Range {
  if (!range.collapsed) return range
  const node = range.startContainer
  if (node.nodeType !== 3) return range
  const text = node.nodeValue ?? ''
  let start = range.startOffset
  let end = range.startOffset
  while (start > 0 && /[\w\u00c0-\uffff]/.test(text[start - 1] ?? '')) start -= 1
  while (end < text.length && /[\w\u00c0-\uffff]/.test(text[end] ?? '')) end += 1
  if (start === end) return range
  const next = document.createRange()
  next.setStart(node, start)
  next.setEnd(node, end)
  return next
}

export function toggleInline(tag: 'mark' | 'code'): void {
  const raw = selectionRange()
  if (!raw) return
  const range = expandToWord(raw)
  const sel = window.getSelection()
  if (!sel) return
  const wrapper = closestElement(range.commonAncestorContainer, tag)
  if (wrapper) {
    wrapper.replaceWith(...Array.from(wrapper.childNodes))
    return
  }
  const element = document.createElement(tag)
  try {
    element.appendChild(range.extractContents())
    range.insertNode(element)
    const after = document.createRange()
    after.setStartAfter(element)
    after.collapse(true)
    sel.removeAllRanges()
    sel.addRange(after)
  } catch {
    document.execCommand('insertHTML', false, `<${tag}>${escapeForInsert(range.toString())}</${tag}>`)
  }
}

function escapeForInsert(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Walks up from a node, returning the first element matching `selectors`. */
export function closestElement(node: Node | null, selectors: string): HTMLElement | null {
  let current: Node | null = node
  while (current) {
    if (current.nodeType === 1) {
      const el = current as HTMLElement
      if (el.matches(selectors)) return el
    }
    current = current.parentNode
  }
  return null
}

export function insertLink(href: string): void {
  const url = href.trim()
  if (!url) return
  const safe = /^(https?:|mailto:|tel:)/i.test(url) ? url : `https://${url}`
  const range = selectionRange()
  if (!range) return
  if (range.collapsed) {
    document.execCommand(
      'insertHTML',
      false,
      `<a href="${escapeForInsert(safe)}" target="_blank" rel="noopener noreferrer">${escapeForInsert(safe)}</a>`,
    )
  } else {
    document.execCommand('createLink', false, safe)
  }
}

export function insertDivider(): void {
  document.execCommand('insertHorizontalRule')
}

export function placeCaret(el: HTMLElement, atStart = false): void {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(atStart)
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

export function blockAtCaret(root: HTMLElement): HTMLElement | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  let node: Node | null = sel.getRangeAt(0).startContainer
  while (node && node !== root) {
    if (node.nodeType === 1 && (node as HTMLElement).parentElement === root) return node as HTMLElement
    node = node.parentNode
  }
  return null
}

export function makeChecklist(itemText = ''): HTMLElement {
  const list = document.createElement('ul')
  const li = document.createElement('li')
  li.setAttribute('data-checked', 'false')
  li.setAttribute('data-task-id', '')
  if (itemText) li.textContent = itemText
  else li.innerHTML = '<br>'
  list.appendChild(li)
  return list
}

export function convertBlock(block: HTMLElement, tagName: 'h1' | 'h2' | 'h3' | 'blockquote' | 'pre' | 'p'): HTMLElement {
  const target = document.createElement(tagName)
  target.innerHTML = block.innerHTML || '<br>'
  block.replaceWith(target)
  placeCaret(target, false)
  return target
}

export function blockToList(block: HTMLElement, ordered: boolean, taskList = false): HTMLElement {
  const list = document.createElement(ordered ? 'ol' : 'ul')
  const li = document.createElement('li')
  if (taskList) {
    li.setAttribute('data-checked', 'false')
    li.setAttribute('data-task-id', '')
  }
  li.innerHTML = block.innerHTML || '<br>'
  list.appendChild(li)
  block.replaceWith(list)
  placeCaret(li, false)
  return list
}

/** Turns the current block (or list items) into a checklist, or toggles it off. */
export function toggleChecklist(): void {
  const range = selectionRange()
  if (!range) return
  const li = closestElement(range.commonAncestorContainer, 'li')
  if (li && li.closest('ul')) {
    const items = Array.from(li.parentElement?.children ?? []).filter(
      (child): child is HTMLElement => child.tagName === 'LI',
    )
    const start = items.indexOf(li as HTMLElement)
    const targets = items.slice(Math.max(0, start))
    const allTasks = targets.every((item) => item.hasAttribute('data-checked'))
    for (const item of targets) {
      if (allTasks) {
        item.removeAttribute('data-checked')
        item.removeAttribute('data-task-id')
      } else {
        item.setAttribute('data-checked', 'false')
        if (!item.getAttribute('data-task-id')) item.setAttribute('data-task-id', '')
      }
    }
    return
  }
  const root = closestElement(range.commonAncestorContainer, '[contenteditable="true"]')
  const block = root ? blockAtCaret(root as HTMLElement) : null
  if (block && (block.tagName === 'P' || block.tagName === 'DIV')) {
    const list = makeChecklist()
    const li2 = list.firstElementChild as HTMLElement
    li2.innerHTML = block.innerHTML || '<br>'
    block.replaceWith(list)
    placeCaret(li2, false)
    return
  }
  document.execCommand('insertHTML', false, '<ul><li data-checked="false" data-task-id=""><br></li></ul><p><br></p>')
}

export function toggleTaskAtEvent(event: MouseEvent, li: HTMLElement): boolean {
  const rect = li.getBoundingClientRect()
  const checkboxX = rect.left + 13
  if (event.clientX >= rect.left && event.clientX <= checkboxX + 12) {
    const checked = li.getAttribute('data-checked') === 'true'
    li.setAttribute('data-checked', checked ? 'false' : 'true')
    return true
  }
  return false
}

export function isTaskItem(node: Node | null): HTMLElement | null {
  return closestElement(node, 'li[data-checked]')
}

/** Inserts a paragraph after the current list item and clears it, exiting the list. */
export function exitList(li: HTMLElement): void {
  const list = li.parentElement
  if (!list) return
  const paragraph = document.createElement('p')
  paragraph.innerHTML = '<br>'
  li.remove()
  const remaining = Array.from(list.children).filter((child) => child.tagName === 'LI')
  if (remaining.length === 0) list.replaceWith(paragraph)
  else list.after(paragraph)
  placeCaret(paragraph, true)
}

/** Serializes a range selection to plain text for copy/prompt actions. */
export function selectionText(fallback: string): string {
  const sel = window.getSelection()
  const text = sel?.toString().trim() ?? ''
  return text || fallback
}
