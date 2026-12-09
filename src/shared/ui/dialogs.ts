import { el, fill, svg } from './dom'
import { icons } from './icons'
import { NOTE_COLORS, type PastelColor } from '../model'
import type { Translator } from '../i18n'

export interface ModalHandle {
  root: HTMLElement
  body: HTMLElement
  close: () => void
}

/** Tiny modal layer shared by dialogs and the settings sheet. */
export class ModalLayer {
  private readonly host: HTMLElement
  private stack: HTMLElement[] = []
  private escapeHandler = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || this.stack.length === 0) return
    event.stopPropagation()
    const top = this.stack[this.stack.length - 1]
    top?.dispatchEvent(new CustomEvent('sn-close'))
  }

  constructor(host: HTMLElement) {
    this.host = host
    window.addEventListener('keydown', this.escapeHandler, true)
  }

  open(options: { title?: string; subtitle?: string; className?: string; onClose?: () => void } = {}): ModalHandle {
    const card = el('div', { class: `sn-modal ${options.className ?? ''}`.trim(), attrs: { role: 'dialog', 'aria-modal': 'true' } })
    const body = el('div', { class: 'sn-modal-body' })
    let closed = false
    const close = (): void => {
      if (closed) return
      closed = true
      const index = this.stack.indexOf(scrim)
      if (index !== -1) this.stack.splice(index, 1)
      scrim.classList.remove('is-in')
      setTimeout(() => scrim.remove(), 160)
      options.onClose?.()
    }
    const scrim = el('div', { class: 'sn-scrim' }, [card])
    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) close()
    })
    scrim.addEventListener('sn-close', close)

    if (options.title) {
      const head = el('div', { class: 'sn-modal-head' }, [
        el('div', { class: 'sn-modal-titles' }, [
          el('h2', { class: 'sn-modal-title', text: options.title }),
          options.subtitle ? el('p', { class: 'sn-modal-subtitle', text: options.subtitle }) : null,
        ]),
        (() => {
          const button = el('button', { class: 'sn-icon-btn', title: 'Close', attrs: { type: 'button', 'aria-label': 'Close' } }, [svg(icons.x, 16)])
          button.addEventListener('click', close)
          return button
        })(),
      ])
      card.append(head)
    }
    card.append(body)
    this.host.append(scrim)
    this.stack.push(scrim)
    requestAnimationFrame(() => scrim.classList.add('is-in'))
    return { root: card, body, close }
  }

  /** Closes the topmost modal; returns true when one was open. */
  closeTop(): boolean {
    const top = this.stack[this.stack.length - 1]
    if (!top) return false
    top.dispatchEvent(new CustomEvent('sn-close'))
    return true
  }

  get openCount(): number {
    return this.stack.length
  }

  dispose(): void {
    window.removeEventListener('keydown', this.escapeHandler, true)
    for (const node of this.stack) node.remove()
    this.stack = []
  }
}

export interface PromptOptions {
  title: string
  label?: string
  value?: string
  placeholder?: string
  confirmLabel?: string
}

/** Promise-based single-field prompt. Resolves `null` on cancel. */
export function askText(modal: ModalLayer, t: Translator, options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      handle.close()
      resolve(value)
    }
    const handle = modal.open({ title: options.title, className: 'sn-modal-small', onClose: () => finish(null) })
    const input = el('input', {
      class: 'sn-input',
      attrs: { type: 'text', value: options.value ?? '', placeholder: options.placeholder ?? '' },
    })
    const field = el('label', { class: 'sn-field' }, [
      options.label ? el('span', { class: 'sn-field-label', text: options.label }) : null,
      input,
    ])
    const footer = el('div', { class: 'sn-modal-actions' })
    const cancel = el('button', { class: 'sn-btn', text: t('dialog.cancel'), attrs: { type: 'button' } })
    const confirm = el('button', {
      class: 'sn-btn sn-btn-primary',
      text: options.confirmLabel ?? t('dialog.confirm'),
      attrs: { type: 'button' },
    })
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', () => finish(input.value.trim()))
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        finish(input.value.trim())
      }
    })
    footer.append(cancel, confirm)
    fill(handle.body, [field, footer])
    requestAnimationFrame(() => {
      input.focus()
      input.select()
    })
  })
}

export interface NameColorOptions {
  title: string
  label?: string
  value?: string
  initialColor?: PastelColor
  confirmLabel?: string
}

/** Name + pastel color picker used for categories and tags. */
export function askNameColor(
  modal: ModalLayer,
  t: Translator,
  options: NameColorOptions,
): Promise<{ name: string; color: PastelColor } | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: { name: string; color: PastelColor } | null): void => {
      if (settled) return
      settled = true
      handle.close()
      resolve(value)
    }
    const handle = modal.open({ title: options.title, className: 'sn-modal-small', onClose: () => finish(null) })
    const input = el('input', {
      class: 'sn-input',
      attrs: { type: 'text', value: options.value ?? '', placeholder: options.label ?? '' },
    })
    let selected: PastelColor = options.initialColor ?? NOTE_COLORS[0]
    const swatches = el('div', { class: 'sn-swatches' })
    for (const color of NOTE_COLORS) {
      const swatch = el('button', {
        class: `sn-swatch sn-color-${color}${color === selected ? ' is-active' : ''}`,
        attrs: { type: 'button', 'aria-label': color },
      })
      swatch.addEventListener('click', () => {
        selected = color
        for (const node of Array.from(swatches.children)) node.classList.remove('is-active')
        swatch.classList.add('is-active')
      })
      swatches.append(swatch)
    }
    const footer = el('div', { class: 'sn-modal-actions' })
    const cancel = el('button', { class: 'sn-btn', text: t('dialog.cancel'), attrs: { type: 'button' } })
    const confirm = el('button', {
      class: 'sn-btn sn-btn-primary',
      text: options.confirmLabel ?? t('dialog.confirm'),
      attrs: { type: 'button' },
    })
    const submit = (): void => {
      const name = input.value.trim()
      if (!name) {
        input.focus()
        return
      }
      finish({ name, color: selected })
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', submit)
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        submit()
      }
    })
    footer.append(cancel, confirm)
    fill(handle.body, [el('label', { class: 'sn-field' }, [input]), swatches, footer])
    requestAnimationFrame(() => input.focus())
  })
}

export function confirmDialog(modal: ModalLayer, t: Translator, message: string, confirmLabel?: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      handle.close()
      resolve(value)
    }
    const handle = modal.open({ className: 'sn-modal-small', onClose: () => finish(false) })
    const footer = el('div', { class: 'sn-modal-actions' })
    const cancel = el('button', { class: 'sn-btn', text: t('dialog.cancel'), attrs: { type: 'button' } })
    const confirm = el('button', {
      class: 'sn-btn sn-btn-danger',
      text: confirmLabel ?? t('dialog.delete'),
      attrs: { type: 'button' },
    })
    cancel.addEventListener('click', () => finish(false))
    confirm.addEventListener('click', () => finish(true))
    footer.append(cancel, confirm)
    fill(handle.body, [el('p', { class: 'sn-dialog-text', text: message }), footer])
  })
}

/** A file picker that never touches host-specific dialog APIs. */
export function pickTextFile(accept = '.json,.md,.txt,.markdown'): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = el('input', { class: 'sn-hidden-input', attrs: { type: 'file', accept } })
    const focusHandler = (): void => {
      setTimeout(() => {
        if (settled) return
        if (!input.files || input.files.length === 0) finish(null)
      }, 600)
    }
    let settled = false
    const finish = (value: { name: string; text: string } | null): void => {
      if (settled) return
      settled = true
      input.remove()
      window.removeEventListener('focus', focusHandler)
      resolve(value)
    }
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) {
        finish(null)
        return
      }
      void file
        .text()
        .then((text) => finish({ name: file.name, text }))
        .catch(() => finish(null))
    })
    window.addEventListener('focus', focusHandler)
    document.body.append(input)
    input.click()
  })
}

export function downloadText(name: string, content: string, mime: string, onDone?: () => void): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const link = el('a', { attrs: { href: url, download: name } })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
  onDone?.()
}
