import { build } from 'esbuild'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

await mkdir(resolve(root, 'plugin/mcp'), { recursive: true })
await build({
  entryPoints: [resolve(root, 'src/integration/codex/server.ts')],
  outfile: resolve(root, 'plugin/mcp/server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  logLevel: 'info',
  banner: { js: '#!/usr/bin/env node' },
})
console.log('built plugin/mcp/server.mjs')
