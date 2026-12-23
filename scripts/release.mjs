// Usage:
//   node scripts/release.mjs prepare <major|minor|patch|x.y.z> [--reviewed]
//   node scripts/release.mjs notes <tag>
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const heading = '## Unreleased'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const lines = (text) => text.split('\n').filter(Boolean)
const fail = (message) => {
  console.error(message)
  process.exit(1)
}

/** Returns the body below a level two heading, up to the next one. */
function section(changelog, matches) {
  const all = changelog.split('\n')
  const start = all.findIndex(matches)
  if (start < 0) return
  const length = all.slice(start + 1).findIndex((line) => line.startsWith('## '))
  return all
    .slice(start + 1, length < 0 ? undefined : start + 1 + length)
    .join('\n')
    .trim()
}

function nextVersion(current, request) {
  const parts = current.split('.').map(Number)
  const index = ['major', 'minor', 'patch'].indexOf(request)
  if (index >= 0)
    return parts.map((part, i) => (i < index ? part : i === index ? part + 1 : 0)).join('.')
  if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(request ?? ''))
    fail('Pass major, minor, patch or a version such as 1.2.3.')
  const wanted = request.split('.').map(Number)
  const changed = wanted.findIndex((part, i) => part !== parts[i])
  if (changed < 0 || wanted[changed] < parts[changed])
    fail(`${request} is not newer than ${current}.`)
  return request
}

/** Lists feat, fix, perf and breaking commits since the last release that left the changelog alone. */
function undocumented() {
  const last = lines(git('tag', '--list', 'v*', '--merged', 'HEAD', '--sort=-v:refname'))[0]
  return lines(git('log', '--no-merges', '--format=%h %s', last ? `${last}..HEAD` : 'HEAD')).filter(
    (commit) => {
      const [hash] = commit.split(' ')
      return (
        /^\S+ ((feat|fix|perf)(\([^)]*\))?|\w+(\([^)]*\))?!):/.test(commit) &&
        !lines(git('show', '--name-only', '--format=', hash)).includes('CHANGELOG.md')
      )
    },
  )
}

function prepare(request, reviewed) {
  if (git('status', '--porcelain')) fail('Commit or stash your changes first.')
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const version = nextVersion(pkg.version, request)
  if (git('tag', '--list', `v${version}`)) fail(`The tag v${version} already exists.`)
  const changelog = readFileSync('CHANGELOG.md', 'utf8')
  if (!section(changelog, (line) => line === heading))
    fail(`CHANGELOG.md has no entries under "${heading}".`)
  const missing = undocumented()
  if (missing.length && !reviewed)
    fail(
      `These commits did not touch CHANGELOG.md:\n\n${missing.join('\n')}\n\n` +
        'Add the entries users should know about, then run this again with --reviewed.',
    )
  const date = new Date().toISOString().slice(0, 10)
  writeFileSync(
    'CHANGELOG.md',
    changelog.replace(/^## Unreleased$/m, `${heading}\n\n## ${version} - ${date}`),
  )
  pkg.version = version
  // npm refuses to publish private packages. Only the first release still has the flag.
  delete pkg.private
  writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`)
  console.log(
    `Prepared ${version}. Review the diff, commit it to main and push the tag v${version}.`,
  )
}

function notes(tag) {
  const { version, private: unpublished } = JSON.parse(readFileSync('package.json', 'utf8'))
  if (tag !== `v${version}`) fail(`The tag ${tag} does not match package.json version ${version}.`)
  if (unpublished) fail('package.json is still private.')
  const changelog = readFileSync('CHANGELOG.md', 'utf8')
  const body = section(changelog, (line) => line.startsWith(`## ${version} - `))
  if (!body) fail(`CHANGELOG.md has no entries for ${version}.`)
  if (section(changelog, (line) => line === heading))
    fail(`CHANGELOG.md still has entries under "${heading}".`)
  console.log(body)
}

const [command, value, flag] = process.argv.slice(2)
if (command === 'prepare') prepare(value, flag === '--reviewed')
else if (command === 'notes') notes(value)
else fail('Use "prepare <version>" or "notes <tag>".')
