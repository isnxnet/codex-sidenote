#!/usr/bin/env node
/**
 * SideNote shared-source synchronization.
 *
 * The canonical copy of `src/shared` lives in dsh-sidenote. This script copies
 * it (and the shared icon) into the sibling repository. It only ever touches
 * the shared directory and `assets/icon.svg`; integration code, manifests,
 * tests, docs and build output are never overwritten.
 *
 * Usage:
 *   node scripts/sync-shared.mjs            # sync from the canonical repo
 *   node scripts/sync-shared.mjs --check    # compare only, exit 1 on drift
 *   node scripts/sync-shared.mjs --force    # allow a dirty destination repo
 */
import { cp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const force = args.includes('--force')

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

async function listFiles(dir, base = dir) {
  const out = []
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)))
    else out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

const ownPkg = await readJson(join(root, 'package.json'))
if (!ownPkg || !['dsh-sidenote', 'codex-sidenote'].includes(ownPkg.name)) {
  console.error('sync-shared: run this from a SideNote repository (package.json name is not a SideNote plugin).')
  process.exit(1)
}

// The canonical shared source is always the dsh-sidenote checkout.
const candidate = resolve(root, '..', 'dsh-sidenote')
const candidatePkg = await readJson(join(candidate, 'package.json'))
const source = ownPkg.name === 'dsh-sidenote' ? root : candidatePkg?.name === 'dsh-sidenote' ? candidate : null
const target = ownPkg.name === 'codex-sidenote' ? root : resolve(root, '..', 'codex-sidenote')

if (!source) {
  console.error('sync-shared: cannot find the canonical dsh-sidenote checkout next to this repository.')
  process.exit(1)
}
if (resolve(source) === resolve(target)) {
  console.error('sync-shared: source and target are the same checkout; nothing to do.')
  process.exit(1)
}

for (const repo of [source, target]) {
  const pkg = await readJson(join(repo, 'package.json'))
  const expected = repo === source ? 'dsh-sidenote' : 'codex-sidenote'
  if (pkg?.name !== expected) {
    console.error(`sync-shared: ${repo} is not the ${expected} repository (found ${pkg?.name ?? 'no package.json'}).`)
    process.exit(1)
  }
  try {
    await stat(join(repo, 'src/integration'))
  } catch {
    console.error(`sync-shared: ${repo} has no src/integration; refusing to overwrite an unknown layout.`)
    process.exit(1)
  }
}

const sharedSource = join(source, 'src/shared')
const sharedTarget = join(target, 'src/shared')
const sourceFiles = await listFiles(sharedSource)
const targetFiles = await listFiles(sharedTarget).catch(() => [])

const drift = []
for (const file of sourceFiles) {
  const a = await readFile(join(sharedSource, file)).catch(() => null)
  const b = await readFile(join(sharedTarget, file)).catch(() => null)
  if (!a || !b || !a.equals(b)) drift.push(file)
}
for (const file of targetFiles) if (!sourceFiles.includes(file)) drift.push(`-${file}`)

const iconSource = join(source, 'assets/icon.svg')
const iconTarget = join(target, 'assets/icon.svg')
const iconDrift = await readFile(iconSource)
  .then(async (a) => !(await readFile(iconTarget).catch(() => null))?.equals(a))
  .catch(() => false)

if (checkOnly) {
  if (drift.length || iconDrift) {
    console.error(`sync-shared: shared source is out of sync (${drift.length} file(s), icon ${iconDrift ? 'differs' : 'ok'}).`)
    for (const file of drift.slice(0, 20)) console.error(`  ${file}`)
    process.exit(1)
  }
  console.log(`sync-shared: ${sourceFiles.length} shared files and the icon are identical.`)
  process.exit(0)
}

if (!force) {
  try {
    const status = execFileSync('git', ['status', '--porcelain', '--', 'src/shared'], {
      cwd: target,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (status.trim()) {
      console.error('sync-shared: the destination has uncommitted changes in src/shared. Commit them or pass --force.')
      process.exit(1)
    }
  } catch {
    // Not a git checkout: still bounded to the shared directory, so proceed.
  }
}

await rm(sharedTarget, { recursive: true, force: true })
await cp(sharedSource, sharedTarget, { recursive: true })
await cp(iconSource, iconTarget)

const afterFiles = await listFiles(sharedTarget)
if (afterFiles.join('\n') !== sourceFiles.join('\n')) {
  console.error('sync-shared: copy verification failed; shared trees differ.')
  process.exit(1)
}
console.log(
  `sync-shared: copied ${sourceFiles.length} shared files from ${source} to ${target}` +
    (drift.length ? ` (replaced ${drift.length} drifted file(s))` : ''),
)
