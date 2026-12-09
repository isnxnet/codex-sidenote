/**
 * Guards the built Codex plugin package: manifest wiring, the MCP entry point,
 * and the widget HTML the server hands to the Codex host.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8')

describe('codex plugin package', () => {
  it('declares a local MCP server and the panel UI', () => {
    const manifest = JSON.parse(read('plugin/.codex-plugin/plugin.json')) as Record<string, unknown>
    expect(manifest.name).toBe('sidenote')
    expect(manifest.mcpServers).toBe('./.mcp.json')

    const mcp = JSON.parse(read('plugin/.mcp.json')) as {
      mcpServers: { sidenote: { command: string; args: string[]; cwd: string } }
    }
    expect(mcp.mcpServers.sidenote.command).toBe('node')
    expect(mcp.mcpServers.sidenote.args).toEqual(['./mcp/server.mjs'])
    expect(mcp.mcpServers.sidenote.cwd).toBe('.')

    expect(existsSync(resolve(root, 'plugin/mcp/server.mjs'))).toBe(true)
    expect(read('plugin/mcp/server.mjs').startsWith('#!/usr/bin/env node')).toBe(true)
    expect(existsSync(resolve(root, 'plugin/assets/icon.svg'))).toBe(true)
  })

  it('ships a self-contained panel with a token placeholder', () => {
    const html = read('plugin/ui/panel.html')
    expect(html).toContain('%%SIDENOTE_TOKEN%%')
    expect(html).toContain('SideNote')
    expect(html).toContain('data-sidenote-panel')
    expect(html.length).toBeGreaterThan(50_000)
    expect(html).not.toContain('<!--SIDENOTE_SCRIPT-->')
  })
})
