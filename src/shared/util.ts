/** Small dependency-free helpers shared by both host integrations. */

export function uid(prefix = ''): string {
  const c = (globalThis as { crypto?: Crypto }).crypto
  const raw = c && typeof c.randomUUID === 'function'
    ? c.randomUUID().replace(/-/g, '')
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}${raw.slice(0, 16)}`
}

export function now(): number {
  return Date.now()
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      /* fall through to JSON */
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, wait: number): ((...args: A) => void) & { flush(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastArgs: A | undefined
  const wrapped = (...args: A) => {
    lastArgs = args
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      const args2 = lastArgs as A
      lastArgs = undefined
      fn(...args2)
    }, wait)
  }
  wrapped.flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
      if (lastArgs) fn(...(lastArgs as A))
      lastArgs = undefined
    }
  }
  wrapped.cancel = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    lastArgs = undefined
  }
  return wrapped
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function tryParseJson<T = unknown>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function startOfDay(value: number | Date = new Date()): number {
  const d = new Date(value)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function addDays(value: number | Date, days: number): number {
  const d = new Date(value)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

/** `YYYY-MM-DD` in the local time zone (the format stored in `data-due`). */
export function toDateInput(value: number | Date): string {
  const d = new Date(value)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Parses a local `YYYY-MM-DD` into a local midnight timestamp, or `null`. */
export function fromDateInput(value: string | null | undefined): number | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const [, y, m, d] = match
  const date = new Date(Number(y), Number(m) - 1, Number(d))
  if (Number.isNaN(date.getTime())) return null
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

export function formatDate(value: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
    }).format(new Date(value))
  } catch {
    return new Date(value).toDateString()
  }
}

export function relativeTime(value: number, locale: string): string {
  const diff = Date.now() - value
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return locale === 'zh' ? '刚刚' : 'just now'
  if (diff < hour) {
    const n = Math.floor(diff / minute)
    return locale === 'zh' ? `${n} 分钟前` : `${n}m ago`
  }
  if (diff < day) {
    const n = Math.floor(diff / hour)
    return locale === 'zh' ? `${n} 小时前` : `${n}h ago`
  }
  if (diff < 7 * day) {
    const n = Math.floor(diff / day)
    return locale === 'zh' ? `${n} 天前` : `${n}d ago`
  }
  return formatDate(value, locale)
}

export function isMac(): boolean {
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  return !!nav && /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent)
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}
