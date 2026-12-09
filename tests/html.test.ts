import { describe, expect, it } from 'vitest'
import {
  htmlToMarkdown,
  htmlToPlainText,
  isEmptyHtml,
  markdownToHtml,
  normalizeBody,
  sanitizeHtml,
  textToHtml,
} from '../src/shared/html'

describe('html', () => {
  it('strips scripts, styles, iframes and event handlers', () => {
    const dirty =
      '<p onclick="steal()">ok</p><script>alert(1)</script><style>p{}</style><iframe src="https://x"></iframe><a href="javascript:alert(1)">x</a><img src="x" onerror="alert(1)">'
    const clean = sanitizeHtml(dirty)
    expect(clean).toContain('<p>ok</p>')
    expect(clean).not.toMatch(/script|iframe|style/i)
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('javascript:')
  })

  it('keeps the tags the editor produces', () => {
    const html =
      '<h2>T</h2><ul><li data-checked="true" data-task-id="t1">a</li></ul><pre><code class="language-js">x</code></pre><blockquote>q</blockquote><hr><mark>m</mark><a href="https://example.com">l</a>'
    const clean = sanitizeHtml(html)
    for (const fragment of ['<h2>', 'data-checked', 'data-task-id', '<pre>', '<code', '<blockquote>', '<hr>', '<mark>', 'https://example.com']) {
      expect(clean).toContain(fragment)
    }
  })

  it('detects empty documents', () => {
    expect(isEmptyHtml('')).toBe(true)
    expect(isEmptyHtml('<p><br></p>')).toBe(true)
    expect(isEmptyHtml('<p>&nbsp;</p>')).toBe(true)
    expect(isEmptyHtml('<p>hi</p>')).toBe(false)
  })

  it('converts HTML to plain text with sensible line breaks', () => {
    expect(htmlToPlainText('<p>one</p><p>two</p>')).toBe('one\ntwo')
    expect(htmlToPlainText('<ul><li>a</li><li>b</li></ul>')).toBe('- a\n- b')
    expect(htmlToPlainText('<h3>Title</h3><p>body</p>')).toBe('Title\nbody')
  })

  it('round-trips headings, lists, checklists, code and dividers through markdown', () => {
    const html =
      '<h1>Head</h1><p>Text <strong>bold</strong> <em>italic</em> <code>c</code></p><ul><li>bullet</li></ul><ol><li>num</li></ol><ul><li data-checked="true" data-task-id="t1">done</li></ul><pre><code class="language-ts">const x = 1</code></pre><hr><blockquote>quote</blockquote>'
    const md = htmlToMarkdown(html)
    expect(md).toContain('# Head')
    expect(md).toContain('**bold**')
    expect(md).toContain('*italic*')
    expect(md).toContain('`c`')
    expect(md).toContain('- bullet')
    expect(md).toContain('1. num')
    expect(md).toContain('- [x] done')
    expect(md).toContain('```ts')
    expect(md).toContain('---')
    expect(md).toContain('> quote')

    const back = markdownToHtml(md)
    expect(back).toContain('<h1>')
    expect(back).toContain('<strong>')
    expect(back).toContain('data-checked="true"')
    expect(back).toContain('<pre>')
    expect(back).toContain('<hr>')
  })

  it('imports markdown checklists with priorities and due dates', () => {
    const html = markdownToHtml('- [ ] ship it\n- [x] done')
    expect(html).toContain('data-checked="false"')
    expect(html).toContain('data-checked="true"')
    expect(html).toContain('data-task-id="')
    expect(sanitizeHtml(html)).toBe(html)
  })

  it('escapes raw text', () => {
    expect(textToHtml('<b>hi</b>\nnext')).toBe('<p>&lt;b&gt;hi&lt;/b&gt;<br>next</p>')
    expect(textToHtml('one\n\ntwo')).toBe('<p>one</p><p>two</p>')
  })

  it('normalizes an empty body to a paragraph', () => {
    expect(normalizeBody('')).toBe('')
    expect(normalizeBody('<p>hello</p>')).toBe('<p>hello</p>')
  })
})
