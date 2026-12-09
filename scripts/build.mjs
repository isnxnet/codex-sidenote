import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

for (const script of ['build-server.mjs', 'build-widget.mjs']) {
  const result = spawnSync(process.execPath, [resolve(root, 'scripts', script)], { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// The manifest points at plugin/assets; mirror the repository-level assets there.
await mkdir(resolve(root, 'plugin/assets'), { recursive: true })
for (const name of ['icon.svg']) {
  await copyFile(resolve(root, 'assets', name), resolve(root, 'plugin/assets', name)).catch(() => {})
}
console.log('build complete: plugin/mcp/server.mjs, plugin/ui/panel.html')
