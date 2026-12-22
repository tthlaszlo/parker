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
// Shared modules can give dynamic entries hashed manifest keys.
function chunk(name) {
  const key = Object.keys(manifest).find((k) => manifest[k].name === name)
  if (!key) throw Error(`Missing chunk: ${name}`)
  return key
}
const core = size('src/index.ts')
const grid = size(chunk('grid'))
const sql = size(chunk('tables'))
check('Core', core, 30000)
check('Grid', grid, 25000)
check('SQL', sql, 10200)
check('Initial SQL view', core + grid + sql, 70000)
for (const name of [
  'add-record',
  'inline',
  'remove',
  'column-picker',
  'schema',
  'structure',
  'console',
  'keys',
  'editor',
  'files',
  'create-csv',
  'xlsx',
  'preload',
])
  if (seen.has(chunk(name))) throw Error(`Eager module: ${name}`)
