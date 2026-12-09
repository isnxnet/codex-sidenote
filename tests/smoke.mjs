#!/usr/bin/env node
/**
 * End-to-end protocol smoke test for the SideNote MCP server.
 * Run `npm run build` first; CI does this before invoking the script.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const serverPath = join(root, 'plugin/mcp/server.mjs')
const home = await mkdtemp(join(tmpdir(), 'sidenote-smoke-'))
const child = spawn(process.execPath, [serverPath], {
  env: { ...process.env, SIDENOTE_HOME: home },
  stdio: ['pipe', 'pipe', 'pipe'],
})
child.stderr.on('data', (chunk) => process.stderr.write(chunk))

let buffer = ''
const pending = new Map()
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
})

let nextId = 0
function rpc(method, params) {
  const id = ++nextId
  return new Promise((resolveRequest, rejectRequest) => {
    pending.set(id, resolveRequest)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => rejectRequest(new Error(`${method} timed out`)), 5000)
  })
}
function unwrap(response) {
  if (response.error) throw new Error(`${response.error.code}: ${response.error.message}`)
  return response.result
}

const checks = []
function check(name, ok, detail = '') {
  checks.push(Boolean(ok))
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

try {
  const init = unwrap(await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'sidenote-smoke', version: '0.1.0' },
  }))
  check('initialize', init.protocolVersion === '2025-06-18')

  const tools = unwrap(await rpc('tools/list', {})).tools.map((tool) => tool.name)
  check('tools/list exposes the nine panel and note tools', tools.length === 9, tools.join(', '))

  const resources = unwrap(await rpc('resources/list', {})).resources
  check('resources/list exposes the panel', resources[0]?.mimeType === 'text/html;profile=mcp-app')

  const gated = unwrap(await rpc('tools/call', { name: 'sidenote_list_notes', arguments: {} }))
  check('AI tools are gated by default', gated.isError && /AI access is off/.test(gated.content[0].text))

  const opened = unwrap(await rpc('tools/call', { name: 'sidenote_open', arguments: {} }))
  check('sidenote_open returns a UI resource', opened._meta?.ui?.resourceUri === 'ui://sidenote/panel.html')

  const html = unwrap(await rpc('resources/read', { uri: 'ui://sidenote/panel.html' })).contents[0]
  const token = /window\.__SIDENOTE_TOKEN__ = "([^"]+)"/.exec(html.text)?.[1]
  check('panel HTML carries the panel token', Boolean(token) && html.text.includes('SideNote'))

  const wrong = unwrap(await rpc('tools/call', { name: 'sidenote_ui_load', arguments: { token: 'nope' } }))
  check('panel writes require the token', wrong.isError === true)

  const loaded = unwrap(await rpc('tools/call', { name: 'sidenote_ui_load', arguments: { token } }))
  check('ui_load returns a versioned database', JSON.parse(loaded.content[0].text).database.version === 1)

  const saved = unwrap(await rpc('tools/call', {
    name: 'sidenote_ui_save',
    arguments: {
      token,
      database: {
        version: 1,
        notes: [{
          id: 'n_smoke',
          title: 'Smoke note',
          body: '<p>hello</p><ul><li data-checked="false" data-task-id="t_smoke">write tests</li></ul>',
          categoryId: 'quick-notes',
          tagIds: [],
          pinned: false,
          project: null,
          order: 0,
          createdAt: 1,
          updatedAt: 2,
          deletedAt: null,
          rev: 1,
        }],
        categories: [{ id: 'quick-notes', name: 'Quick Notes', color: 'amber', order: 0, builtin: true }],
        tags: [],
        settings: {
          language: 'en',
          showCompleted: true,
          defaultCategoryId: 'quick-notes',
          lastNoteId: 'n_smoke',
          aiAccess: true,
        },
      },
    },
  }))
  check('ui_save persists the database', JSON.parse(saved.content[0].text).ok === true)

  const listed = unwrap(await rpc('tools/call', { name: 'sidenote_list_notes', arguments: {} }))
  check('AI can read notes once enabled', !listed.isError && listed.content[0].text.includes('Smoke note'))

  const agentNote = unwrap(await rpc('tools/call', {
    name: 'sidenote_create_note',
    arguments: { title: 'Agent note', body: '- [ ] first task' },
  }))
  check('AI can create a Markdown note', !agentNote.isError && agentNote.content[0].text.includes('Agent note'))

  const created = JSON.parse(agentNote.content[0].text)
  const read = unwrap(await rpc('tools/call', { name: 'sidenote_read_note', arguments: { id: created.id } }))
  check('AI can read a single note', !read.isError && read.content[0].text.includes('first task'))

  const updated = unwrap(await rpc('tools/call', {
    name: 'sidenote_update_note',
    arguments: { id: created.id, title: 'Renamed by agent', pinned: true },
  }))
  check('AI can update a note', !updated.isError && updated.content[0].text.includes('Renamed by agent'))

  const openTasks = JSON.parse(unwrap(await rpc('tools/call', {
    name: 'sidenote_list_tasks',
    arguments: { filter: 'open' },
  })).content[0].text).tasks
  const target = openTasks.find((task) => task.text === 'first task')
  check('list_tasks exposes task ids', Boolean(target?.id && target?.noteId))

  const completed = unwrap(await rpc('tools/call', {
    name: 'sidenote_update_task',
    arguments: { noteId: target.noteId, taskId: target.id, checked: true, priority: 'high' },
  }))
  check('AI can complete a task', !completed.isError)

  const after = JSON.parse(unwrap(await rpc('tools/call', {
    name: 'sidenote_list_tasks',
    arguments: { filter: 'open' },
  })).content[0].text).tasks
  check('completed tasks leave the open filter', !after.some((task) => task.id === target.id))

  const reloaded = unwrap(await rpc('tools/call', { name: 'sidenote_ui_load', arguments: { token } }))
  check('writes survive a reload', JSON.parse(reloaded.content[0].text).database.notes.length >= 2)

  const files = await readdir(home)
  check('atomic write keeps a backup', files.includes('notes.backup.json'), files.join(', '))
} finally {
  child.kill()
  await rm(home, { recursive: true, force: true })
}

console.log(`\n${checks.filter(Boolean).length}/${checks.length} smoke checks passed`)
process.exit(checks.every(Boolean) ? 0 : 1)
