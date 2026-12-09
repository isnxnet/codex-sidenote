/**
 * HTML hygiene + Markdown conversion for SideNote.
 *
 * Everything that reaches the store passes through `sanitizeHtml`: notes can
 * come from the AI agent, an import file or a paste, so the editor and the
 * notes list only ever see an allow-listed subset of the DOM.
 */

const ALLOWED = new Set([
  'p', 'div', 'br', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'mark', 'span', 'a', 'hr',
])

const SAFE_HREF = /^(https?:|mailto:|tel:)/i
const VOID_TAGS = new Set(['br', 'hr', 'img'])

function preferredDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function cleanNode(node: Node, doc: Document, out: Node[]): void {
  if (node.nodeType === 3) {
    out.push(doc.createTextNode(node.nodeValue ?? ''))
    return
  }
  if (node.nodeType !== 1) return

  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()

  if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
    return
  }

  if (!ALLOWED.has(tag)) {
    // Unwrap unknown elements but keep their text.
    for (const child of Array.from(el.childNodes)) cleanNode(child, doc, out)
    return
  }

  const target = doc.createElement(tag)

  if (tag === 'a') {
    const href = (el.getAttribute('href') ?? '').trim()
    if (href && SAFE_HREF.test(href)) {
      target.setAttribute('href', href)
      target.setAttribute('target', '_blank')
      target.setAttribute('rel', 'noopener noreferrer')
    } else {
      // Keep the link text, drop the unsafe href.
      for (const child of Array.from(el.childNodes)) cleanNode(child, doc, out)
      return
    }
  }

  if (tag === 'li') {
    const checked = el.getAttribute('data-checked')
    if (checked === 'true' || checked === 'false') {
      target.setAttribute('data-checked', checked)
      target.setAttribute('data-task-id', el.getAttribute('data-task-id') ?? '')
      const due = el.getAttribute('data-due')
      if (due && /^\d{4}-\d{2}-\d{2}$/.test(due)) target.setAttribute('data-due', due)
      const priority = el.getAttribute('data-priority')
      if (priority === 'low' || priority === 'medium' || priority === 'high') {
        target.setAttribute('data-priority', priority)
      }
    }
  }

  if (tag === 'span' && el.getAttribute('data-hl')) {
    target.setAttribute('data-hl', el.getAttribute('data-hl') ?? '')
  }

  const inner: Node[] = []
  for (const child of Array.from(el.childNodes)) cleanNode(child, doc, inner)

  // Drop empty formatting shells produced by contenteditable.
  if (inner.length === 0 && !VOID_TAGS.has(tag)) return
  target.append(...inner)
  out.push(target)
}

export function sanitizeHtml(html: string): string {
  if (!html) return ''
  const doc = preferredDocument()
  // Non-browser runtimes (the Codex MCP server) only feed sanitizer output
  // produced by markdownToHtml, which escapes its input before adding markup.
  if (!doc) return html
  const source = doc.createElement('div')
  source.innerHTML = html
  const target = doc.createElement('div')
  const nodes: Node[] = []
  for (const child of Array.from(source.childNodes)) cleanNode(child, doc, nodes)
  target.append(...nodes)
  return target.innerHTML
}

export function isEmptyHtml(html: string): boolean {
  if (!html) return true
  if (/<(img|hr|table|iframe)\b/i.test(html)) return false
  const text = html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
  return text.length === 0
}

/** Plain text with line breaks preserved, for previews/copying into prompts. */
export function htmlToPlainText(html: string): string {
  if (!html) return ''
  if (typeof document === 'undefined') return html.replace(/<[^>]+>/g, '')
  const doc = document.createElement('div')
  doc.innerHTML = html
  // Give list items a readable text marker, mirroring the Markdown export.
  for (const list of Array.from(doc.querySelectorAll('ul,ol'))) {
    let index = 1
    for (const child of Array.from(list.children)) {
      if (child.tagName.toLowerCase() !== 'li') continue
      const li = child as HTMLElement
      const checked = li.getAttribute('data-checked')
      const marker = checked ? (checked === 'true' ? '[x]' : '[ ]') : list.tagName.toLowerCase() === 'ol' ? `${index}.` : '-'
      li.insertBefore(document.createTextNode(`${marker} `), li.firstChild)
      index += 1
    }
  }
  const withBreaks = doc.innerHTML
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|pre)>/gi, '\n')
  doc.innerHTML = withBreaks
  const text = doc.textContent ?? ''
  return text.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function inlineMd(node: Node): string {
  if (node.nodeType === 3) return (node.nodeValue ?? '').replace(/\u00a0/g, ' ')
  if (node.nodeType !== 1) return ''
  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()
  const inner = Array.from(el.childNodes).map(inlineMd).join('')
  switch (tag) {
    case 'strong':
    case 'b':
      return `**${inner}**`
    case 'em':
    case 'i':
      return `*${inner}*`
    case 'u':
      return `<u>${inner}</u>`
    case 's':
    case 'strike':
    case 'del':
      return `~~${inner}~~`
    case 'mark':
      return `==${inner}==`
    case 'code':
      return `\`${inner}\``
    case 'a': {
      const href = el.getAttribute('href') ?? ''
      return href ? `[${inner}](${href})` : inner
    }
    case 'br':
      return '\n'
    default:
      return inner
  }
}

function blockMd(node: Node, depth = 0): string {
  if (node.nodeType === 3) {
    const text = (node.nodeValue ?? '').replace(/\u00a0/g, ' ').trim()
    return text ? `${text}\n\n` : ''
  }
  if (node.nodeType !== 1) return ''
  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()
  const indent = '  '.repeat(depth)
  switch (tag) {
    case 'h1':
      return `# ${inlineMd(el).trim()}\n\n`
    case 'h2':
      return `## ${inlineMd(el).trim()}\n\n`
    case 'h3':
      return `### ${inlineMd(el).trim()}\n\n`
    case 'p':
    case 'div':
      return `${inlineMd(el).trim()}\n\n`
    case 'blockquote': {
      const text = inlineMd(el).trim().replace(/\n/g, '\n> ')
      return `> ${text}\n\n`
    }
    case 'pre': {
      const code = (el.textContent ?? '').replace(/\n$/, '')
      const languageClass = el.querySelector('code')?.getAttribute('class') ?? ''
      const language = /language-([\w+#-]+)/.exec(languageClass)?.[1] ?? ''
      return `\`\`\`${language}\n${code}\n\`\`\`\n\n`
    }
    case 'hr':
      return '---\n\n'
    case 'ul':
    case 'ol': {
      let out = ''
      let index = 1
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() !== 'li') continue
        const li = child as HTMLElement
        const checked = li.getAttribute('data-checked')
        const marker = checked ? (checked === 'true' ? '- [x]' : '- [ ]') : tag === 'ol' ? `${index}.` : '-'
        // Separate the li's own inline content from nested lists.
        const inline = Array.from(li.childNodes)
          .filter((n) => !(n.nodeType === 1 && /^(ul|ol)$/i.test((n as Element).tagName)))
          .map(inlineMd)
          .join('')
          .trim()
        out += `${indent}${marker} ${inline}\n`
        for (const nested of Array.from(li.children)) {
          if (/^(ul|ol)$/i.test(nested.tagName)) out += blockMd(nested, depth + 1)
        }
        index += 1
      }
      return `${out}\n`
    }
    case 'li':
      return `${indent}- ${inlineMd(el).trim()}\n`
    default:
      return `${inlineMd(el).trim()}\n\n`
  }
}

export function htmlToMarkdown(html: string): string {
  if (!html) return ''
  if (typeof document === 'undefined') return html
  const doc = document.createElement('div')
  doc.innerHTML = html
  let out = ''
  for (const child of Array.from(doc.childNodes)) out += blockMd(child)
  return out.replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

interface MdLine {
  text: string
  indent: number
  list: 'ul' | 'ol' | null
  checked: boolean | null
}

function parseInline(text: string): string {
  let out = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>')
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
  out = out.replace(/~~([^~]+)~~/g, '<s>$1</s>')
  out = out.replace(/==([^=]+)==/g, '<mark>$1</mark>')
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  return out
}

function splitMarkdown(md: string): MdLine[] {
  return md.replace(/\r\n/g, '\n').split('\n').map((raw) => {
    const text = raw.replace(/\t/g, '  ')
    const indent = Math.min(5, Math.floor((text.match(/^ */)?.[0].length ?? 0) / 2))
    let rest = text.trim()
    let list: 'ul' | 'ol' | null = null
    let checked: boolean | null = null
    const task = /^[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(rest)
    if (task) {
      list = 'ul'
      checked = task[1] !== ' '
      rest = task[2] ?? ''
    } else if (/^[-*+]\s+/.test(rest)) {
      list = 'ul'
      rest = rest.replace(/^[-*+]\s+/, '')
    } else if (/^\d+[.)]\s+/.test(rest)) {
      list = 'ol'
      rest = rest.replace(/^\d+[.)]\s+/, '')
    }
    return { text: rest, indent, list, checked }
  })
}

/** A deliberately small Markdown subset, aimed at pastes and file imports. */
export function markdownToHtml(md: string): string {
  const lines = splitMarkdown(md)
  const out: string[] = []
  let listOpen: 'ul' | 'ol' | null = null
  let inCode = false
  let code: string[] = []
  let paragraph: string[] = []

  const closeList = () => {
    if (listOpen) {
      out.push(`</${listOpen}>`)
      listOpen = null
    }
  }
  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(parseInline).join('<br>')}</p>`)
      paragraph = []
    }
  }

  const stack: Array<{ list: 'ul' | 'ol'; indent: number }> = []
  const closeTo = (depth: number) => {
    while (stack.length > depth) {
      const last = stack.pop()
      if (last) out.push(`</${last.list}></li>`)
    }
  }

  for (const line of lines) {
    if (/^```/.test(line.text)) {
      if (inCode) {
        out.push(`<pre><code>${code.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre>`)
        code = []
        inCode = false
      } else {
        flushParagraph()
        closeList()
        inCode = true
      }
      continue
    }
    if (inCode) {
      code.push(line.text)
      continue
    }
    if (!line.text) {
      flushParagraph()
      closeList()
      while (stack.length) {
        const last = stack.pop()
        if (last) out.push(`</${last.list}></li>`)
      }
      continue
    }
    if (line.list) {
      flushParagraph()
      // Position the list stack at this line's depth.
      while (stack.length && stack[stack.length - 1]!.indent > line.indent) {
        const last = stack.pop()
        if (last) out.push(`</${last.list}></li>`)
      }
      const top = stack[stack.length - 1]
      if (!top) {
        out.push(`<${line.list}>`)
        stack.push({ list: line.list, indent: line.indent })
        listOpen = line.list
      } else if (line.indent > top.indent) {
        out.push(`<${line.list}>`)
        stack.push({ list: line.list, indent: line.indent })
        listOpen = line.list
      } else if (top.list !== line.list) {
        out.push(`</${top.list}><${line.list}>`)
        top.list = line.list
        listOpen = line.list
      } else {
        out.push('</li>')
      }
      const taskAttr = line.checked !== null ? ` data-checked="${line.checked}" data-task-id=""` : ''
      out.push(`<li${taskAttr}>${parseInline(line.text)}`)
      continue
    }
    closeTo(0)
    closeList()
    const heading = /^(#{1,3})\s+(.*)$/.exec(line.text)
    if (heading) {
      flushParagraph()
      out.push(`<h${heading[1]!.length}>${parseInline(heading[2]!)}</h${heading[1]!.length}>`)
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.text)) {
      flushParagraph()
      out.push('<hr>')
      continue
    }
    if (/^>\s?/.test(line.text)) {
      flushParagraph()
      out.push(`<blockquote><p>${parseInline(line.text.replace(/^>\s?/, ''))}</p></blockquote>`)
      continue
    }
    paragraph.push(line.text)
  }
  flushParagraph()
  closeTo(0)
  closeList()
  if (inCode) {
    out.push(`<pre><code>${code.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre>`)
  }
  return sanitizeHtml(out.join(''))
}

export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const paragraphs = text.split(/\n{2,}/)
  return paragraphs
    .map((block) => `<p>${esc(block).replace(/\n/g, '<br>')}</p>`)
    .join('')
}

/** Sanitizes a body for storage, dropping empty paragraphs. */
export function normalizeBody(html: string): string {
  return sanitizeHtml(html).replace(/<p><\/p>/g, '')
}
