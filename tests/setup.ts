/**
 * jsdom does not implement `document.execCommand`. A small stand-in keeps the
 * editor controller deterministic under test: it understands the commands the
 * shared editor actually issues, and records everything else.
 */

if (typeof Range !== 'undefined' && !Range.prototype.getBoundingClientRect) {
  const emptyRect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }
  Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList
}

if (typeof window !== 'undefined' && !window.localStorage) {
  const memory = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, String(value)),
      removeItem: (key: string) => void memory.delete(key),
      clear: () => memory.clear(),
      key: (index: number) => Array.from(memory.keys())[index] ?? null,
      get length() {
        return memory.size
      },
    },
  })
}

if (typeof document !== 'undefined' && typeof document.execCommand !== 'function') {
  const applied: Array<{ command: string; value: string }> = []

  const insertHtmlAtCaret = (html: string): void => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    range.deleteContents()
    const holder = document.createElement('div')
    holder.innerHTML = html
    const fragment = document.createDocumentFragment()
    while (holder.firstChild) fragment.append(holder.firstChild)
    const last = fragment.lastChild
    range.insertNode(fragment)
    if (last) {
      const after = document.createRange()
      after.setStartAfter(last)
      after.collapse(true)
      selection.removeAllRanges()
      selection.addRange(after)
    }
  }

  document.execCommand = ((command: string, _showUi?: boolean, value?: string) => {
    const argument = typeof value === 'string' ? value : ''
    applied.push({ command, value: argument })
    switch (command) {
      case 'insertHTML':
        insertHtmlAtCaret(argument)
        return true
      case 'insertText':
        insertHtmlAtCaret(argument.replace(/&/g, '&amp;').replace(/</g, '&lt;'))
        return true
      case 'formatBlock': {
        const selection = window.getSelection()
        if (!selection || selection.rangeCount === 0) return true
        let node: Node | null = selection.getRangeAt(0).startContainer
        while (node && node.nodeType !== 1) node = node.parentNode
        while (node && !['P', 'DIV', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'PRE', 'LI'].includes((node as HTMLElement).tagName)) {
          node = node.parentNode
        }
        if (!node) return true
        const tag: string = argument.replace(/[<>]/gu, '').toLowerCase()
        const replacement = document.createElement(tag === 'blockquote' ? 'blockquote' : tag === 'pre' ? 'pre' : tag)
        replacement.innerHTML = (node as HTMLElement).innerHTML || '<br>'
        replacement.ownerDocument.defaultView
        ;(node as ChildNode).replaceWith(replacement)
        return true
      }
      case 'insertUnorderedList':
      case 'insertOrderedList': {
        insertHtmlAtCaret(
          command === 'insertOrderedList' ? '<ol><li>item</li></ol><p><br></p>' : '<ul><li>item</li></ul><p><br></p>',
        )
        return true
      }
      case 'createLink': {
        const selection = window.getSelection()
        if (!selection || selection.rangeCount === 0) return true
        const range = selection.getRangeAt(0)
        const anchor = document.createElement('a')
        anchor.setAttribute('href', argument)
        anchor.setAttribute('target', '_blank')
        anchor.setAttribute('rel', 'noopener noreferrer')
        anchor.append(range.extractContents())
        range.insertNode(anchor)
        return true
      }
      default:
        return true
    }
  }) as typeof document.execCommand

  Object.defineProperty(window, '__snExecCalls', { value: applied, configurable: true })
}
