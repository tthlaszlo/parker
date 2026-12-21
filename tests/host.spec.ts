import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { test as base, expect, type Page } from '@playwright/test'
import type { ParkerStudio } from '../src'

type Command = { text: string; values: (string | number)[] }

// Only these synthetic statements can reach SQLite. The host uses format
// placeholders and processes percent escapes only when it receives values.
function execute(db: DatabaseSync, { text, values }: Command) {
  if (text.includes('FROM information_schema.tables'))
    return [{ entity: 'stock%s', kind: 'BASE TABLE', ns: 'main' }]
  if (
    text.includes('FROM information_schema.columns') &&
    text.includes('c.table_schema=%s AND c.table_name=%s') &&
    values[0] === 'main' &&
    values[1] === 'stock%s'
  )
    return [
      ['id', 'integer', 'NO', null, 1],
      ['note', 'text', 'NO', null, 0],
    ]
  if (
    text === 'SELECT `id`, `note` FROM `main`.`stock%s` ORDER BY `id` ASC LIMIT 51 OFFSET 0' &&
    !values.length
  ) {
    const rows = db
      .prepare(text)
      .all()
      .map(({ id, note }) => [id, note])
    return { columns: [{ name: 'id' }, 'note'], rows, rowCount: rows.length }
  }
  if (
    text !== 'UPDATE `main`.`stock%%s` SET `note` = %s WHERE `id` = %s' &&
    text !== 'DELETE FROM `main`.`stock%%s` WHERE `id` = %s'
  )
    throw Error('Unsupported statement')
  const sql = text.replace(/%%|%s/g, (token) => (token === '%%' ? '%' : '?'))
  if (db.prepare(sql).run(...values).changes !== 1) throw Error('Expected one changed row')
  return []
}

function inventory(note: string) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE "stock%s" ("id" INTEGER PRIMARY KEY, "note" TEXT NOT NULL UNIQUE);
    CREATE TABLE "links" ("item" INTEGER REFERENCES "stock%s" ("id"));
    INSERT INTO "stock%s" VALUES (2, 'reserved'), (3, 'spare');
    INSERT INTO "links" VALUES (2);
  `)
  db.prepare('INSERT INTO "stock%s" VALUES (1, ?)').run(note)
  return db
}

type Host = { pending: Promise<void>; release: () => void; batches: number[] }

const test = base.extend<{ host: Host }>({
  host: async ({ page }, use) => {
    const current = inventory('current')
    const previous = inventory('previous')
    const batches: number[] = []
    let started!: () => void
    const pending = new Promise<void>((resolve) => {
      started = resolve
    })
    let release!: () => void
    const delay = new Promise<void>((resolve) => {
      release = resolve
    })
    const server = createServer(async (req, res) => {
      if (req.url === '/') {
        res.setHeader('Content-Type', 'text/html')
        res.end(
          '<parker-studio style="height:500px"></parker-studio><script type="module" src="/index.js"></script>',
        )
        return
      }
      if (req.url && /^\/[\w-]+\.js$/.test(req.url)) {
        try {
          res.setHeader('Content-Type', 'text/javascript')
          res.end(readFileSync(`dist${req.url}`))
        } catch {
          res.writeHead(404).end()
        }
        return
      }
      if (
        req.method !== 'POST' ||
        req.headers['content-type'] !== 'application/json' ||
        !['/previous', '/current'].includes(req.url ?? '')
      ) {
        res.writeHead(404).end()
        return
      }
      const db = req.url === '/previous' ? previous : current
      res.setHeader('Content-Type', 'application/json')
      try {
        let body = ''
        for await (const chunk of req) body += chunk
        const request: { command: Command } | { batch: Command[] } = JSON.parse(body)
        if ('command' in request) {
          const data = execute(db, request.command)
          if (db === previous && !Array.isArray(data)) {
            started()
            await delay
          }
          res.end(JSON.stringify({ data }))
          return
        }
        const data = []
        db.exec('BEGIN')
        try {
          for (const command of request.batch) data.push(execute(db, command))
          db.exec('COMMIT')
          res.end(JSON.stringify({ data }))
        } catch {
          db.exec('ROLLBACK')
          res.writeHead(409).end(JSON.stringify({ message: 'Batch rolled back' }))
        } finally {
          batches.push(data.length)
        }
      } catch {
        res.writeHead(400).end(JSON.stringify({ message: 'Query rejected' }))
      }
    })
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('Missing fixture port')
      await page.goto(`http://127.0.0.1:${address.port}`)
      await use({ pending, release, batches })
    } finally {
      release()
      server.close()
      server.closeAllConnections()
      current.close()
      previous.close()
    }
  },
})

async function connect(page: Page, databaseId: 'previous' | 'current') {
  await page.locator('parker-studio').evaluate((node: ParkerStudio, id) => {
    async function post(body: unknown, signal: AbortSignal) {
      // Simulate a host that cannot cancel an already dispatched read.
      const response = await fetch(`/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: id === 'previous' ? undefined : signal,
      })
      const payload = await response.json()
      if (!response.ok) throw Error(payload.message)
      if (id === 'previous' && payload.data.rows)
        node.dataset.late = signal.aborted ? 'aborted' : 'active'
      return payload.data
    }
    node.config = {
      databaseId: id,
      dialect: 'mariadb',
      pageSize: 50,
      parameters: { style: 'format', escapePercent: true },
      queryFn: (text, values, { signal }) => post({ command: { text, values } }, signal),
      transactionFn: (queries, { signal }) =>
        post(
          { batch: queries.map(({ sql, params }) => ({ text: sql, values: params ?? [] })) },
          signal,
        ),
      onError: (error) => {
        node.dataset.error = error.message
      },
      onEvent: (event) => {
        node.dataset[event] = id
      },
    }
  }, databaseId)
}

test('maps callback results and binds format values across queries and atomic batches', async ({
  page,
  host,
}) => {
  const studio = page.locator('parker-studio')
  const cells = page.getByRole('gridcell')
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const select = (row: number) => page.getByLabel(`Select row ${row}`).check()
  const edit = async (value: string) => {
    await click('Edit')
    await page.getByRole('textbox', { name: 'note', exact: true }).fill(value)
    await click('Save')
  }
  const remove = async (second: number) => {
    await select(1)
    await select(second)
    await click('Delete')
    await page.getByRole('dialog').getByText('Delete', { exact: true }).click()
  }
  await connect(page, 'current')
  await expect(cells).toHaveText(['1', 'current', '2', 'reserved', '3', 'spare'])
  await select(1)
  await edit('reserved')
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Query rejected')
  await expect(studio).toHaveAttribute('data-error', 'Query rejected')
  await expect(studio).not.toHaveAttribute('data-saved')
  const note = "O'Brien 50% %s %%"
  await page.getByRole('dialog').getByRole('textbox', { name: 'note', exact: true }).fill(note)
  await click('Save')
  const expected = ['1', note, '2', 'reserved', '3', 'spare']
  await expect(cells).toHaveText(expected)
  await remove(2)
  await expect(page.getByRole('alert')).toContainText('Batch rolled back')
  await expect(studio).toHaveAttribute('data-error', 'Batch rolled back')
  expect(host.batches).toEqual([1])
  await click('Refresh data')
  await expect(cells).toHaveText(expected)
  await remove(3)
  await expect(cells).toHaveText(['2', 'reserved'])
  expect(host.batches).toEqual([1, 2])
})

test('drops a delayed host response after switching database IDs', async ({ page, host }) => {
  await connect(page, 'previous')
  await host.pending
  await connect(page, 'current')
  const studio = page.locator('parker-studio')
  await expect(studio).toHaveAttribute('data-ready', 'current')
  host.release()
  await expect(studio).toHaveAttribute('data-late', 'aborted')
  await expect(page.getByRole('gridcell')).toHaveText([
    '1',
    'current',
    '2',
    'reserved',
    '3',
    'spare',
  ])
  await expect(studio).toHaveAttribute('data-ready', 'current')
  await expect(studio).not.toHaveAttribute('data-error')
})
