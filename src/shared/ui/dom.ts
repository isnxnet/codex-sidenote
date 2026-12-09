/**
 * Tiny DOM helpers shared by both hosts. Framework-free on purpose: the same
 * code runs inside the DSH React tree (mounted into a host div) and inside the
 * Codex MCP-App webview.
 */

const XHTML_NS = 'http://www.w3.org/1999/xhtml'

/** Create an element with optional class, attributes (data-*), and children/text. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: {
    class?: string
    text?: string
    html?: string
    attrs?: Record<string, string | number | boolean | null | undefined>
    title?: string
  } = {},
  children: Array<Node | string | null | undefined> = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (options.class) node.className = options.class
  if (options.title !== undefined) node.title = options.title
  if (options.text !== undefined) node.textContent = options.text
  if (options.html !== undefined) node.innerHTML = options.html
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value === null || value === undefined || value === false) continue
      node.setAttribute(key, value === true ? '' : String(value))
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue
    node.append(child)
  }
  return node
}

/** Replace every child of a container. */
export function fill(container: Element, children: Array<Node | string | null | undefined>): void {
  container.replaceChildren()
  for (const child of children) {
    if (child === null || child === undefined) continue
    container.append(child)
  }
}

/** Parse a trusted static SVG string into an element. Icons are authored in this repo. */
export function svg(markup: string, size = 18): HTMLElement {
  const wrapper = document.createElementNS(XHTML_NS, 'span')
  wrapper.className = 'sn-icon'
  wrapper.style.width = `${size}px`
  wrapper.style.height = `${size}px`
  wrapper.innerHTML = markup
  const element = wrapper.firstElementChild
  if (element) {
    element.setAttribute('width', String(size))
    element.setAttribute('height', String(size))
  }
  return wrapper as unknown as HTMLElement
}

/** True when the event target is inside (or is) the given element. */
export function eventIn(target: EventTarget | null, container: Element | null): boolean {
  return target instanceof Node && container !== null && container.contains(target)
}

/** Prevent the browser default only when the predicate holds. */
export function onKey(callback: (event: KeyboardEvent) => void): (event: KeyboardEvent) => void {
  return (event) => {
    if (event.isComposing) return
    callback(event)
  }
}

/** Small snackbar queue; toasts never overlap the editor toolbar. */
export function createToaster(host: HTMLElement): { show: (text: string, tone?: 'info' | 'error') => void; dispose: () => void } {
  const layer = el('div', { class: 'sn-toasts', attrs: { role: 'status', 'aria-live': 'polite' } })
  host.append(layer)
  let timer: ReturnType<typeof setTimeout> | null = null
  const show = (text: string, tone: 'info' | 'error' = 'info'): void => {
    const node = el('div', { class: `sn-toast sn-toast-${tone}`, text })
    layer.append(node)
    requestAnimationFrame(() => node.classList.add('is-in'))
    setTimeout(() => {
      node.classList.remove('is-in')
      setTimeout(() => node.remove(), 200)
    }, 2600)
    if (timer) clearTimeout(timer)
    timer = null
  }
  return {
    show,
    dispose: () => {
      if (timer) clearTimeout(timer)
      layer.remove()
    },
  }
}
