import { el, svg } from './dom'
import { icons, type IconName } from './icons'

export interface MenuItem {
  label: string
  icon?: IconName
  hint?: string
  danger?: boolean
  checked?: boolean
  disabled?: boolean
  onSelect: () => void
}

export interface MenuHandle {
  close: () => void
  element: HTMLElement
}

/** Anchored popover menu. One menu is open at a time per layer. */
export class MenuLayer {
  private readonly host: HTMLElement
  private current: MenuHandle | null = null
  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.current) return
    const target = event.target
    if (target instanceof Node && this.current.element.contains(target)) return
    this.close()
  }
  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.close()
  }
  private readonly onScroll = (): void => this.close()
  private readonly onResize = (): void => this.close()

  constructor(host: HTMLElement) {
    this.host = host
    window.addEventListener('pointerdown', this.onPointerDown, true)
    window.addEventListener('keydown', this.onKey, true)
    window.addEventListener('scroll', this.onScroll, true)
    window.addEventListener('resize', this.onResize)
  }

  open(anchor: HTMLElement, items: Array<MenuItem | 'divider'>): MenuHandle {
    this.close()
    const element = el('div', { class: 'sn-menu', attrs: { role: 'menu' } })
    for (const item of items) {
      if (item === 'divider') {
        element.append(el('div', { class: 'sn-menu-divider' }))
        continue
      }
      const button = el(
        'button',
        {
          class: `sn-menu-item${item.danger ? ' is-danger' : ''}${item.disabled ? ' is-disabled' : ''}`,
          attrs: { type: 'button', role: 'menuitem', disabled: item.disabled ?? false },
        },
        [
          item.icon ? svg(icons[item.icon], 15) : el('span', { class: 'sn-menu-icon-space' }),
          el('span', { class: 'sn-menu-label', text: item.label }),
          item.hint ? el('span', { class: 'sn-menu-hint', text: item.hint }) : null,
          item.checked ? svg(icons.check, 14) : null,
        ],
      )
      button.addEventListener('click', () => {
        if (item.disabled) return
        this.close()
        item.onSelect()
      })
      element.append(button)
    }
    this.host.append(element)
    const rect = anchor.getBoundingClientRect()
    const hostRect = this.host.getBoundingClientRect()
    const width = 210
    let left = rect.right - hostRect.left - width
    if (left < 8) left = Math.min(rect.left - hostRect.left, hostRect.width - width - 8)
    element.style.left = `${Math.max(8, left)}px`
    element.style.top = `${rect.bottom - hostRect.top + 6}px`
    element.style.width = `${width}px`
    // Flip above the anchor when there is no room below.
    requestAnimationFrame(() => {
      const height = element.getBoundingClientRect().height
      const spaceBelow = hostRect.height - (rect.bottom - hostRect.top)
      if (height + 12 > spaceBelow) {
        element.style.top = `${Math.max(6, rect.top - hostRect.top - height - 6)}px`
      }
    })
    const handle: MenuHandle = {
      element,
      close: () => {
        element.remove()
        if (this.current === handle) this.current = null
      },
    }
    this.current = handle
    return handle
  }

  close(): void {
    this.current?.close()
    this.current = null
  }

  dispose(): void {
    this.close()
    window.removeEventListener('pointerdown', this.onPointerDown, true)
    window.removeEventListener('keydown', this.onKey, true)
    window.removeEventListener('scroll', this.onScroll, true)
    window.removeEventListener('resize', this.onResize)
  }
}
