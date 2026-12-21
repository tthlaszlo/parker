import { expect, test } from '@playwright/test'

test('atomic SQL import, folder changes and isolated session state', async ({ page }) => {
  await page.goto('/')
  const studio = page.locator('parker-studio').first()
  const click = (name: string) => studio.getByRole('button', { name, exact: true }).click()
  await click('SQL console')
  await click('New folder')
  const field = studio.getByRole('textbox', { name: 'Folder name' })
  await field.fill('Demo')
  await click('Save')
  const file = (name: string, buffer = Buffer.from('SELECT 42')) => ({
    name,
    mimeType: 'text/plain',
    buffer,
  })
  const picker = studio.locator('input[type=file]')
  await picker.setInputFiles([file('first.sql'), file('bad.sql', Buffer.from([255]))])
  await expect(studio.getByRole('alert')).toContainText('UTF-8')
  await expect(studio.getByText('Demo/first.sql')).toHaveCount(0)
  await picker.setInputFiles([file('first.sql'), file('second.SQL')])
  await expect(studio.locator('.cm-content')).toHaveText('SELECT 42')
  await expect(studio.getByText('Run a query to see results')).toBeVisible()
  await picker.setInputFiles(file('first.sql', Buffer.from('SELECT 99')))
  await expect(studio.getByRole('alert')).toContainText('duplicate')
  await click('Rename folder')
  await field.fill('Reports')
  await click('Save')
  await click('Reports/first.sql')
  await expect(studio.locator('.cm-content')).toHaveText('SELECT 42')
  await studio.evaluate((s) => {
    const other = document.createElement('parker-studio')
    other.config = (s as typeof other).config
    document.body.append(other)
  })
  const other = page.locator('parker-studio').last()
  await other.getByRole('button', { name: 'SQL console' }).click()
  await expect(other.getByLabel('Folder name')).not.toContainText('Reports')
  await studio.evaluate((s) => {
    const element = s as HTMLElementTagNameMap['parker-studio']
    if (element.config) element.config = { ...element.config, databaseId: 'other' }
  })
  await click('SQL console')
  await expect(studio.getByLabel('Folder name')).not.toContainText('Reports')
  await expect(studio.locator('.cm-content')).toHaveText('SELECT 1')
})

test('host restores saved text and active path for the same database', async ({ page }) => {
  await page.goto('/')
  const studio = page.locator('parker-studio')
  const click = (name: string) => studio.getByRole('button', { name, exact: true }).click()
  for (const id of ['one', 'two', 'one']) {
    await studio.evaluate((s, id) => {
      const element = s as HTMLElementTagNameMap['parker-studio']
      if (element.config)
        element.config = {
          ...element.config,
          databaseId: id,
          snippetStore: {
            load: (scope) => JSON.parse(sessionStorage.getItem(scope.databaseId) ?? 'null'),
            save: (scope, data) => sessionStorage.setItem(scope.databaseId, JSON.stringify(data)),
          },
        }
    }, id)
    await click('SQL console')
    if (id === 'two') await expect(studio.locator('.cm-content')).toHaveText('SELECT 1')
    else if (!(await page.evaluate(() => sessionStorage.getItem('one')))) {
      await studio.locator('input[type=file]').setInputFiles({
        name: 'saved.sql',
        mimeType: 'text/plain',
        buffer: Buffer.from('SELECT 77'),
      })
      await expect(studio.locator('.cm-content')).toHaveText('SELECT 77')
      await page.reload()
    } else {
      await expect(studio.locator('.cm-content')).toHaveText('SELECT 77')
      await click('Rename snippet')
      await studio.getByLabel('Folder/name').fill('Reports/test')
      await click('Save')
      await studio.getByLabel('Folder name').selectOption('Reports')
      await click('Delete folder and its snippets')
      await click('Delete')
      await expect(studio.getByText('Reports/test')).toHaveCount(0)
    }
  }
})
