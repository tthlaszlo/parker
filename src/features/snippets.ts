import type { Context } from '../core/ui'
import { labels } from '../messages'
import { consoleLabels } from '../messages/console'

export function snippets(ctx: Context) {
  const { config, state, signal, run } = ctx
  const l = labels(config, consoleLabels)
  const keys = (prefix: string) =>
    [...state.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length))
  const names = () => keys('snippet:')
  const folders = () => keys('folder:')
  function valid(part: string) {
    return (
      !!part && part.trim() === part && !['.', '..'].includes(part) && !/[/\\\p{Cc}]/u.test(part)
    )
  }
  function check(name: string, folder = false) {
    const parts = name.split('/')
    if (
      parts.length > (folder ? 1 : 2) ||
      !parts.every(valid) ||
      names().includes(name) ||
      folders().includes(name) ||
      names().includes(parts[0])
    )
      throw Error(l.invalidSnippet)
  }
  function put(name: string, text: string) {
    if (name.includes('/')) state.set('folder:' + name.split('/')[0], '')
    state.set('snippet:' + name, text)
  }
  function move(name: string, to?: string) {
    for (const prefix of ['snippet:', 'params:', 'draft:']) {
      const value = state.get(prefix + name)
      if (to && value !== undefined) state.set(prefix + to, value)
      state.delete(prefix + name)
    }
  }
  const store = config.features?.snippets === false ? undefined : config.snippetStore
  const scope = { databaseId: config.databaseId ?? '', dialect: config.dialect }
  function fail() {
    state.set('snippetStorage', 'failed')
    run(() => {
      throw Error(l.storeError)
    })
  }
  if (store && !state.has('snippetStorage')) {
    try {
      if (!scope.databaseId) throw Error()
      const data = store.load({ ...scope })
      if (data) {
        for (const folder of data.folders) {
          check(folder, true)
          state.set('folder:' + folder, '')
        }
        for (const { name, text } of data.snippets) {
          check(name)
          if (typeof text !== 'string') throw Error()
          put(name, text)
        }
        if (names().includes(data.active)) state.set('activeSnippet', data.active)
      }
      state.set('snippetStorage', 'ready')
    } catch {
      for (const name of names()) move(name)
      for (const folder of folders()) state.delete('folder:' + folder)
      fail()
    }
  }
  function persist(active: string) {
    state.set('activeSnippet', active)
    if (store && state.get('snippetStorage') === 'ready' && !signal.aborted) {
      try {
        store.save(
          { ...scope },
          {
            folders: folders(),
            snippets: names().map((name) => ({ name, text: state.get('snippet:' + name) ?? '' })),
            active,
          },
        )
      } catch {
        fail()
      }
    }
  }
  async function importFiles(files: File[], prefix: string) {
    const batch = new Map<string, string>()
    let bytes = 0
    for (const file of files) {
      const name = prefix + file.name
      bytes += file.size
      if (!valid(file.name) || !/^.+\.sql$/i.test(file.name) || bytes > 1048576)
        throw Error(l.invalidSqlFile)
      if (batch.has(name)) throw Error(l.invalidSnippet)
      const buffer = await file.arrayBuffer()
      signal.throwIfAborted()
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch {
        throw Error(l.invalidSqlFile)
      }
      if (!text.trim() || text.includes('\0')) throw Error(l.invalidSqlFile)
      batch.set(name, text)
    }
    for (const name of batch.keys()) check(name)
    for (const [name, text] of batch) put(name, text)
    return batch.keys().next().value
  }
  return { names, folders, check, put, move, persist, importFiles }
}
