import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const manifest = JSON.parse(readFileSync('dist/.vite/manifest.json', 'utf8'))
const seen = new Set()
function size(key) {
  if (seen.has(key)) return 0
  seen.add(key)
  const part = manifest[key]
  return (
    gzipSync(readFileSync('dist/' + part.file)).length +
    (part.imports ?? []).reduce((sum, k) => sum + size(k), 0)
  )
}
function check(name, bytes, budget) {
  console.log(name, bytes, 'gzip bytes')
  if (bytes > budget) throw Error(name + ' exceeds ' + budget)
}
const core = size('src/index.ts')
const grid = size(Object.keys(manifest).find((k) => manifest[k].name === 'grid'))
const sql = size('src/features/tables.ts')
check('Core', core, 30000)
check('Grid', grid, 25000)
check('SQL', sql, 15000)
check('Initial SQL view', core + grid + sql, 70000)
for (const name of ['console', 'keys', 'editor', 'files', 'xlsx'])
  if (seen.has('src/features/' + name + '.ts')) throw Error('Eager module: ' + name)
