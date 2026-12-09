import { build } from 'esbuild'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const result = await build({
  entryPoints: [resolve(root, 'src/integration/codex/widget.ts')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: 'es2020',
  minify: true,
  loader: { '.css': 'text' },
  logLevel: 'info',
})

const js = result.outputFiles[0]?.text ?? ''
const template = await readFile(resolve(root, 'src/integration/codex/panel.html'), 'utf8')
const html = template.replace(
  '<!--SIDENOTE_SCRIPT-->',
  `<script>${js.replace(/<\/script/gi, '<\\/script')}</script>`,
)

await mkdir(resolve(root, 'plugin/ui'), { recursive: true })
await writeFile(resolve(root, 'plugin/ui/panel.html'), html, 'utf8')
await rm(resolve(root, 'src/integration/codex/panel.html.tmp'), { force: true })
console.log(`built plugin/ui/panel.html (${Math.round(html.length / 1024)} KB)`)
