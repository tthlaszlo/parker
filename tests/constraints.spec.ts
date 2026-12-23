import { expect, type Page, test } from '@playwright/test'

/** Records schema statements on a sample host, and lets a test change what the server holds. */
async function host(page: Page, dialect: 'postgresql' | 'mariadb' = 'postgresql') {
  await page.goto('/')
  await expect(page.getByText('Structure', { exact: true })).toBeVisible()
  const studio = page.locator('parker-studio')
  await studio.evaluate(async (node, dialect) => {
    const element = node as import('../src').ParkerStudio
    const { sample } = await import('/sample.ts' as string)
    const query = sample(true).queryFn
    const writes: string[] = []
    element.dataset.writes = '[]'
    element.config = {
      dialect,
      databaseId: 'constraints-' + dialect,
      queryFn: async (sql: string, params: import('../src').Params) => {
        if (/^(CREATE|ALTER|DROP) /.test(sql)) {
          writes.push(sql)
          element.dataset.writes = JSON.stringify(writes)
          if (element.dataset.refuse) throw Error('other objects depend on it')
          return []
        }
        if (sql.includes('character_set_client'))
          return [{ client: element.dataset.charset ?? 'utf8mb4' }]
        if (element.dataset.unreadable && /AS (clustered|computed)/.test(sql))
          throw Error('permission denied')
        const rows = await query(sql, params)
        const { changed } = element.dataset
        if (changed && sql.includes('AS computed'))
          return rows.map((row: object) => ({ ...row, required: 1 }))
        if (changed && sql.includes('AS clustered'))
          return rows.map((row: object) => ({ ...row, definition: 'something else' }))
        const dropped = !element.dataset.refuse && writes.some((write) => write.includes('_pkey'))
        if (dropped && sql.includes('AS pk')) return rows.map((row: object) => ({ ...row, pk: 0 }))
        return rows
      },
    }
  }, dialect)
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  return studio
}

async function open(page: Page, change: string) {
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Alter table', exact: true }).click()
  await dialog.getByLabel('Change').selectOption(change)
  return dialog
}
const click = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).click()

test('previews a unique index', async ({ page }) => {
  const studio = await host(page)
  const dialog = await open(page, 'Create index')
  await dialog.getByLabel('Index name').fill('by_name')
  await dialog.getByLabel('Available column').selectOption('name')
  await click(page, 'Add column')
  await click(page, 'Preview SQL')
  const plain = 'CREATE INDEX "by_name" ON "public"."projects" ("name")'
  await expect(dialog.locator('pre')).toHaveText(plain)
  await click(page, 'Back to form')
  await dialog.getByLabel('Unique').check()
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(plain.replace('CREATE', 'CREATE UNIQUE'))
  await expect(studio).toHaveAttribute('data-writes', '[]')
})

test('refuses actions the columns cannot take and rechecks them at confirm', async ({ page }) => {
  const studio = await host(page)
  const dialog = await open(page, 'Add constraint')
  await dialog.getByLabel('Constraint type').selectOption('FOREIGN KEY')
  const local = dialog.getByRole('group', { name: 'Local columns' })
  await local.getByLabel('Available column').selectOption('tasks')
  await local.getByText('Add column').click()
  await dialog.getByLabel('Referenced table').selectOption('"public"."teams"')
  const remote = dialog.getByRole('group', { name: 'Referenced columns' })
  await remote.getByLabel('Available column').selectOption('id')
  await remote.getByText('Add column').click()
  const added =
    'ALTER TABLE "public"."projects" ADD FOREIGN KEY ("tasks") REFERENCES "public"."teams" ("id")'
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(added)
  await click(page, 'Back to form')
  await expect(dialog.getByText('also deletes or changes')).toBeHidden()
  await dialog.getByLabel('On delete').selectOption('SET NULL')
  // The columns are read once an action depends on them.
  await expect(async () => {
    await click(page, 'Preview SQL')
    await expect(dialog.getByRole('alert')).toHaveText(
      'tasks is NOT NULL, so SET NULL cannot be used.',
      { timeout: 100 },
    )
  }).toPass()
  await dialog.getByLabel('On delete').selectOption('CASCADE')
  await dialog.getByLabel('On update').selectOption('CASCADE')
  await expect(dialog.getByText('also deletes or changes')).toBeVisible()
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(`${added} ON DELETE CASCADE ON UPDATE CASCADE`)
  await click(page, 'Back to form')
  await dialog.getByLabel('On delete').selectOption('NO ACTION')
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(`${added} ON UPDATE CASCADE`)
  await studio.evaluate((node) => {
    node.dataset.changed = 'yes'
  })
  await click(page, 'Confirm change')
  await expect(dialog.getByRole('alert')).toHaveText(
    'The columns changed on the server. Review them again.',
  )
  await expect(dialog.getByLabel('On update')).toHaveValue('CASCADE')
  await expect(studio).toHaveAttribute('data-writes', '[]')
})

test('combines CHECK comparisons without free-form SQL', async ({ page }) => {
  await host(page)
  const dialog = await open(page, 'Add constraint')
  await dialog.getByLabel('Constraint type').selectOption('CHECK')
  await expect(dialog.getByLabel('Combine with')).toBeHidden()
  await expect(dialog.getByText('passes when it evaluates to NULL')).toBeVisible()
  await dialog.getByLabel('Column name').selectOption('tasks')
  await dialog.getByLabel('Comparison').selectOption('>')
  await dialog.getByLabel('Numeric value').fill('0')
  await click(page, 'Add condition')
  await expect(dialog.getByLabel('Column name').last()).toBeFocused()
  await dialog.getByLabel('Column name').last().selectOption('name')
  await dialog.getByLabel('Comparison').last().selectOption('<>')
  await dialog.getByLabel('Compare with').last().selectOption('text')
  await dialog.getByLabel('Text value').fill("O'Brien")
  await click(page, 'Add condition')
  await dialog.getByLabel('Column name').last().selectOption('owner')
  await dialog.getByLabel('Compare with').last().selectOption('column')
  await dialog.getByLabel('Other column').last().selectOption('name')
  await expect(dialog.getByLabel('Numeric value').last()).toBeHidden()
  await expect(dialog.getByLabel('Other column').first()).toBeHidden()
  await click(page, 'Add condition')
  await dialog.getByLabel('Column name').last().selectOption('status')
  await dialog.getByLabel('Comparison').last().selectOption('IS NOT NULL')
  await expect(dialog.getByLabel('Compare with').last()).toBeDisabled()
  await dialog.getByLabel('Combine with').selectOption('OR')
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(
    `ALTER TABLE "public"."projects" ADD CHECK ("tasks" > 0 OR "name" <> 'O''Brien' OR "owner" = "name" OR "status" IS NOT NULL)`,
  )
  await click(page, 'Back to form')
  await dialog.getByLabel('Text value').fill('a\\b')
  await click(page, 'Preview SQL')
  await expect(dialog.getByRole('alert')).toContainText('backslashes')
  for (let i = 0; i < 3; i++)
    await dialog.getByRole('button', { name: 'Remove condition' }).first().click()
  await expect(dialog.getByLabel('Combine with')).toBeHidden()
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(
    'ALTER TABLE "public"."projects" ADD CHECK ("tasks" > 0)',
  )
})

test('drops the primary key after acknowledgement and leaves the rows readable', async ({
  page,
}) => {
  const studio = await host(page)
  const statement = 'ALTER TABLE "public"."projects" DROP CONSTRAINT "projects_pkey"'
  const dialog = await open(page, 'Drop constraint')
  await dialog.getByLabel('Constraint to drop').selectOption('projects_pkey · PRIMARY KEY')
  await expect(dialog.getByText('PRIMARY KEY (id)')).toBeVisible()
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(statement)
  await expect(dialog.getByText('Removes PRIMARY KEY projects_pkey')).toBeVisible()
  await expect(dialog.getByText('cannot edit or delete rows')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeDisabled()

  // A refusal keeps the form and its choice.
  await studio.evaluate((node) => {
    node.dataset.refuse = 'yes'
  })
  await dialog.getByRole('checkbox').check()
  await click(page, 'Confirm change')
  await expect(dialog.getByRole('alert')).toHaveText('other objects depend on it')
  await expect(dialog.getByLabel('Constraint to drop')).toHaveValue('projects_pkey · PRIMARY KEY')

  await studio.evaluate((node) => {
    node.dataset.refuse = ''
  })
  await click(page, 'Preview SQL')
  await dialog.getByRole('checkbox').check()
  await click(page, 'Confirm change')
  await expect(dialog).toHaveCount(0)
  await expect(studio).toHaveAttribute('data-writes', JSON.stringify([statement, statement]))
  await page.getByRole('button', { name: 'Data', exact: true }).click()
  await page.getByRole('checkbox', { name: /row 1$/i }).check()
  await expect(page.getByRole('button', { name: 'View', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('drops only the object as it was reviewed', async ({ page }) => {
  const studio = await host(page)
  const dialog = await open(page, 'Drop index')
  const choice = dialog.getByLabel('Index to drop')
  await click(page, 'Preview SQL')
  await expect(dialog.getByRole('alert')).toHaveText(/Choose what to drop|Loading/)
  await choice.selectOption('projects_pkey · PRIMARY KEY')
  await expect(dialog.getByText('Use Drop constraint.')).toBeVisible()
  await click(page, 'Preview SQL')
  await expect(dialog.getByRole('alert')).toContainText('belongs to the constraint projects_pkey')
  await choice.selectOption('projects_name_idx · INDEX')
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText('DROP INDEX "public"."projects_name_idx"')
  await studio.evaluate((node) => {
    node.dataset.changed = 'yes'
  })
  await dialog.getByRole('checkbox').check()
  await click(page, 'Confirm change')
  await expect(dialog.getByRole('alert')).toHaveText('It changed on the server. Review it again.')
  await expect(choice).toHaveValue('')
  await choice.selectOption('projects_name_idx · INDEX')
  await expect(dialog.getByText('something else')).toBeVisible()
  await expect(studio).toHaveAttribute('data-writes', '[]')
})

test('shows why the list cannot be read and tries again', async ({ page }) => {
  const studio = await host(page)
  await studio.evaluate((node) => {
    node.dataset.unreadable = 'yes'
  })
  const dialog = await open(page, 'Drop constraint')
  await expect(dialog.getByText('permission denied')).toBeVisible()
  await studio.evaluate((node) => {
    node.dataset.unreadable = ''
  })
  await click(page, 'Preview SQL')
  await expect(dialog.getByRole('alert')).toHaveText('permission denied')
  await expect(dialog.getByLabel('Constraint to drop').locator('option')).toHaveCount(3)
  await expect(studio).toHaveAttribute('data-writes', '[]')
})

test('names MariaDB keys and checks by their kind', async ({ page }) => {
  const studio = await host(page, 'mariadb')
  const dialog = await open(page, 'Drop constraint')
  const choice = dialog.getByLabel('Constraint to drop')
  for (const [name, sql] of [
    ['PRIMARY · PRIMARY KEY', 'DROP PRIMARY KEY'],
    ['project_team · FOREIGN KEY', 'DROP FOREIGN KEY `project_team`'],
    ['tasks_nonnegative · CHECK', 'DROP CONSTRAINT `tasks_nonnegative`'],
  ]) {
    await choice.selectOption(name)
    await click(page, 'Preview SQL')
    await expect(dialog.locator('pre')).toHaveText('ALTER TABLE `public`.`projects` ' + sql)
    await click(page, 'Back to form')
  }
  await dialog.getByLabel('Change').selectOption('Drop index')
  await dialog.getByLabel('Index to drop').selectOption('projects_name_idx · INDEX')
  await click(page, 'Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(
    'ALTER TABLE `public`.`projects` DROP INDEX `projects_name_idx`',
  )
  await click(page, 'Back to form')
  await dialog.getByLabel('Change').selectOption('Add constraint')
  await dialog.getByLabel('Constraint type').selectOption('FOREIGN KEY')
  await expect(dialog.getByLabel('On delete').locator('option')).toHaveText([
    'NO ACTION',
    'RESTRICT',
    'CASCADE',
    'SET NULL',
  ])
  await expect(studio).toHaveAttribute('data-writes', '[]')
})

test('sends no text the client character set would alter', async ({ page }) => {
  const studio = await host(page, 'mariadb')
  await studio.evaluate((node) => {
    node.dataset.charset = 'latin1'
  })
  const dialog = await open(page, 'Add constraint')
  await dialog.getByLabel('Constraint type').selectOption('CHECK')
  await dialog.getByLabel('Column name').selectOption('name')
  await dialog.getByLabel('Compare with').selectOption('text')
  await dialog.getByLabel('Text value').fill('Győr')
  await click(page, 'Preview SQL')
  await click(page, 'Confirm change')
  await expect(dialog.getByRole('alert')).toContainText('(latin1) can store this text altered')
  await expect(dialog.getByLabel('Text value')).toHaveValue('Győr')
  await expect(studio).toHaveAttribute('data-writes', '[]')
})
