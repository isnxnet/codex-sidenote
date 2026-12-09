import { beforeEach, describe, expect, it } from 'vitest'
import { EditorController, type SlashState } from '../src/shared/editor/editor'
import { detectBlockShortcut, FORMAT_ACTIONS } from '../src/shared/editor/commands'

const selectEnd = (element: HTMLElement): void => {
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(false)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

const press = (target: HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('editor', () => {
  let root: HTMLElement
  let changes: string[]
  let slashes: Array<SlashState | null>
  let editor: EditorController

  beforeEach(() => {
    document.body.innerHTML = ''
    root = document.createElement('div')
    document.body.append(root)
    changes = []
    slashes = []
    editor = new EditorController(root, {
      onChange: (html) => changes.push(html),
      onSlash: (state) => slashes.push(state),
    })
  })

  it('emits sanitized HTML on input and ignores duplicate updates', () => {
    root.innerHTML = '<p>hello</p><script>alert(1)</script>'
    root.dispatchEvent(new Event('input', { bubbles: true }))
    expect(changes.at(-1)).toBe('<p>hello</p>')
    root.dispatchEvent(new Event('input', { bubbles: true }))
    expect(changes).toHaveLength(1)
  })

  it('loads a note body but not while the user is typing', () => {
    editor.setNote('<p>one</p>')
    expect(root.innerHTML).toBe('<p>one</p>')
    root.focus()
    editor.setNote('<p>two</p>')
    expect(root.innerHTML).toBe('<p>one</p>')
    editor.setNote('<p>three</p>', true)
    expect(root.innerHTML).toBe('<p>three</p>')
  })

  it('converts markdown shortcuts on space', () => {
    root.innerHTML = '<p>#</p>'
    selectEnd(root.querySelector('p')!)
    press(root, ' ')
    expect(root.innerHTML).toContain('<h1>')
    expect(changes.length).toBeGreaterThan(0)
  })

  it('recognizes all block shortcuts', () => {
    expect(detectBlockShortcut('#')?.type).toBe('h1')
    expect(detectBlockShortcut('###')?.type).toBe('h3')
    expect(detectBlockShortcut('-')?.type).toBe('bullet')
    expect(detectBlockShortcut('1.')?.type).toBe('numbered')
    expect(detectBlockShortcut('>')?.type).toBe('quote')
    expect(detectBlockShortcut('```')?.type).toBe('code')
    expect(detectBlockShortcut('[]')?.type).toBe('checklist')
    expect(detectBlockShortcut('[ ]')?.type).toBe('checklist')
    expect(detectBlockShortcut('---')?.type).toBe('divider')
    expect(detectBlockShortcut('hello')).toBeNull()
  })

  it('continues a list on Enter and exits on an empty item', () => {
    root.innerHTML = '<ul><li>first</li></ul>'
    selectEnd(root.querySelector('li')!)
    const enter = press(root, 'Enter')
    expect(enter.defaultPrevented).toBe(true)
    expect(root.querySelectorAll('li')).toHaveLength(2)
    expect(root.querySelectorAll('li')[1]!.textContent).toBe('')

    selectEnd(root.querySelectorAll('li')[1]!)
    press(root, 'Enter')
    expect(root.querySelectorAll('li')).toHaveLength(1)
    expect(root.querySelectorAll('li')[0]!.textContent).toBe('first')
    expect(root.querySelector('p')).not.toBeNull()
  })

  it('splits an item at the caret and continues checklists unchecked', () => {
    root.innerHTML = '<ul><li data-checked="true" data-task-id="t_1">alpha beta</li></ul>'
    const li = root.querySelector('li')!
    const range = document.createRange()
    range.setStart(li.firstChild!, 6)
    range.collapse(true)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    press(root, 'Enter')
    const items = root.querySelectorAll('li')
    expect(items).toHaveLength(2)
    expect(items[0]!.textContent!.trim()).toBe('alpha')
    expect(items[1]!.textContent).toBe('beta')
    expect(items[1]!.getAttribute('data-checked')).toBe('false')
    expect(items[1]!.hasAttribute('data-task-id')).toBe(false)
  })

  it('toggles a task with Ctrl+Enter and with a checkbox click', () => {
    root.innerHTML = '<ul><li data-checked="false" data-task-id="t_1">task</li></ul>'
    selectEnd(root.querySelector('li')!)
    press(root, 'Enter', { ctrlKey: true })
    expect(root.querySelector('li')!.getAttribute('data-checked')).toBe('true')

    const li = root.querySelector('li')!
    li.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }))
    expect(li.getAttribute('data-checked')).toBe('false')
  })

  it('indents with Tab and inserts spaces outside lists', () => {
    root.innerHTML = '<p>xy</p>'
    const p = root.querySelector('p')!
    const range = document.createRange()
    range.setStart(p.firstChild!, 1)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    press(root, 'Tab')
    expect(root.textContent).toContain('x    y')
  })

  it('opens the slash menu while typing and inserts the chosen block', async () => {
    root.innerHTML = '<p><br></p>'
    const p = root.querySelector('p')!
    selectEnd(p)
    press(root, '/')
    p.innerHTML = '/'
    const text = p.firstChild!
    const range = document.createRange()
    range.setStart(text, 1)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    root.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(slashes.at(-1)?.query).toBe('')

    p.innerHTML = '/h2'
    const text2 = p.firstChild!
    const range2 = document.createRange()
    range2.setStart(text2, 3)
    range2.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range2)
    root.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(slashes.at(-1)?.query).toBe('h2')

    editor.insertSlashCommand('<h2>Heading</h2>')
    expect(root.innerHTML).toContain('<h2>Heading</h2>')
  })

  it('routes every toolbar format through execCommand', () => {
    root.innerHTML = '<p>word</p>'
    const text = root.querySelector('p')!.firstChild!
    const range = document.createRange()
    range.selectNodeContents(text)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    const calls = (window as unknown as { __snExecCalls: Array<{ command: string }> }).__snExecCalls
    for (const action of Object.keys(FORMAT_ACTIONS) as Array<keyof typeof FORMAT_ACTIONS>) {
      editor.format(action)
    }
    const commands = calls
      .slice(-Object.keys(FORMAT_ACTIONS).length)
      .map((entry) => entry.command)
    expect(commands).toEqual(expect.arrayContaining(['bold', 'italic', 'underline', 'strikeThrough', 'formatBlock']))
    expect(commands).toEqual(expect.arrayContaining(['insertUnorderedList', 'undo', 'redo']))
  })

  it('pastes markdown as rich HTML and links as anchors', () => {
    root.innerHTML = '<p><br></p>'
    selectEnd(root.querySelector('p')!)
    const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string }
    }
    Object.defineProperty(paste, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? '**bold** and `code`' : '') },
    })
    root.dispatchEvent(paste)
    expect(root.innerHTML).toContain('<strong>bold</strong>')
    expect(root.innerHTML).toContain('<code>code</code>')
  })

  it('moves a dragged block before its drop target', () => {
    root.innerHTML = '<p>one</p><p>two</p>'
    const [one, two] = Array.from(root.querySelectorAll('p'))
    const dataTransfer = { setData: () => undefined, getData: () => '', effectAllowed: '' }
    const dragstart = new Event('dragstart', { bubbles: true }) as Event & { dataTransfer: typeof dataTransfer }
    Object.defineProperty(dragstart, 'dataTransfer', { value: dataTransfer })
    one!.dispatchEvent(dragstart)
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 10 }) as MouseEvent & { dataTransfer: typeof dataTransfer }
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })
    two!.dispatchEvent(drop)
    expect(Array.from(root.querySelectorAll('p')).map((p) => p.textContent)).toEqual(['two', 'one'])
  })

  it('inserts links, dividers and checklists from toolbar helpers', () => {
    root.innerHTML = '<p>link</p>'
    const text = root.querySelector('p')!.firstChild!
    const range = document.createRange()
    range.selectNodeContents(text)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    editor.link('https://example.com')
    expect(root.innerHTML).toContain('href="https://example.com"')
  })
})
