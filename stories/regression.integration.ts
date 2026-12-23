import { expect, test } from '@playwright/test'

test('grid / loading', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-grid--loading&viewMode=story')
  const status = page.getByRole('status')
  await expect(status).toHaveText('Loading projects')
  await expect(status.locator('.skeleton')).toBeVisible()
  await expect(status.locator('.spinner')).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
})

for (const state of ['default', 'empty', 'compact-dark']) {
  test(`grid / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-grid--${state}&viewMode=story`)
    const grid = page.getByRole('grid')
    const all = grid.getByLabel('Select page')
    if (state === 'empty') {
      await expect(all).toBeDisabled()
      await expect(grid.getByRole('row')).toHaveCount(1)
      return
    }
    await expect(grid.getByText('<b>Atlas</b>')).toBeVisible()
    const first = grid.getByRole('row').nth(1)
    await expect(first).toHaveCSS('height', state === 'default' ? '36px' : '28px')
    await first.getByRole('checkbox').check()
    await expect(all).toHaveJSProperty('indeterminate', true)
    await all.check()
    await expect(all).toBeChecked()
    if (state === 'compact-dark') {
      await grid.evaluate((view) => {
        view.scrollTop = view.scrollHeight
      })
      await expect(grid.getByLabel('Select row 500')).toBeChecked()
      expect(await grid.getByRole('row').count()).toBeLessThan(30)
    }
  })
}

for (const state of ['tables', 'read-only', 'narrow-dark', 'keys']) {
  test(`studio / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const studio = page.locator('parker-studio')
    if (state === 'keys') {
      await expect(studio.getByText('forest')).toBeVisible()
      // Every sample key sits in a prefix folder.
      const heading = studio.locator('aside strong')
      const items = studio.locator('aside .list button')
      await expect(heading).toHaveText('Keys · 3')
      await studio.getByPlaceholder('Search keys').fill('nothing')
      await expect(items).toHaveText(['▸ session:', '▸ app:'])
      await studio.getByRole('button', { name: 'Open prefix app:', exact: true }).click()
      await expect(heading).toHaveText('Keys · 2')
      await expect(items).toHaveText(['All keys', 'app:theme', 'app:version'])
      return
    }
    await expect(studio.getByText('Field Notes 1', { exact: true })).toBeVisible()
    if (state === 'read-only') {
      await expect(studio.getByTitle('Create table')).toHaveCount(0)
      await expect(studio.getByText('SQL console', { exact: true })).toHaveCount(0)
      await studio.getByLabel('Select row 1', { exact: true }).check()
      await expect(studio.getByRole('button', { name: 'View', exact: true })).toBeVisible()
      await expect(studio.getByRole('button', { name: /^(Edit|Delete|Duplicate)$/ })).toHaveCount(0)
    } else if (state === 'narrow-dark') {
      await expect(studio.locator('.studio')).toHaveAttribute('data-mode', 'dark')
      await expect(studio).toHaveCSS('width', '375px')
      expect(await studio.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(375)
    } else {
      await studio.getByLabel('Select page').check()
      await expect(studio.getByText('50 selected')).toBeVisible()
      await studio.getByRole('button', { name: 'Next', exact: true }).click()
      await expect(studio.getByText('51–100')).toBeVisible()
      await expect(studio.getByLabel('Select page')).not.toBeChecked()
    }
  })
}

for (const state of ['listing-tables', 'listing-failed']) {
  test(`studio / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const studio = page.locator('parker-studio')
    const note = studio.locator('.listing')
    await expect(studio.getByText('Field Notes 1', { exact: true })).toBeVisible()
    await expect(note).toHaveRole('status')
    await expect(note).toContainText(
      state === 'listing-tables' ? 'Loading the rest of the tables' : 'table list is incomplete',
    )
    await expect(note.getByRole('button', { name: 'Retry table list' })).toHaveCount(
      state === 'listing-tables' ? 0 : 1,
    )
    expect(await note.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  })
}

test('studio / stored-catalog', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--stored-catalog&viewMode=story')
  const studio = page.locator('parker-studio')
  await expect(studio.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await expect(studio.locator('[data-table]')).toHaveCount(3)
  await expect(studio.locator('aside .listing')).toHaveText('Checking the saved table list…')
  const note = studio.locator('main .listing')
  await expect(note).toHaveText('Continuing when the saved table details are confirmed…')
  await expect(note).toHaveRole('status')
  expect(await note.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  await expect(studio.locator('dialog')).toHaveCount(0)
})

test('studio / expired key keeps the string draft', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--expired-key&viewMode=story')
  const dialog = page.getByRole('dialog', { name: 'Edit string' })
  await expect(dialog.getByRole('alert')).toContainText('The key no longer exists')
  await expect(dialog.locator('textarea')).toHaveValue('Typed before the key expired')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('main pre')).toHaveText('forest')
})

test('studio / changed key entry keeps the draft', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--changed-entry&viewMode=story')
  const dialog = page.getByRole('dialog', { name: 'Edit hash entry' })
  await expect(dialog.getByRole('alert')).toContainText('changed since it was read')
  await expect(dialog.getByRole('textbox', { name: 'Value' })).toHaveValue('Meadow')
  await expect(dialog.getByRole('button', { name: 'Delete' })).toBeVisible()
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('gridcell').nth(1)).toHaveText('Forest')
})

test('studio / refused key entry keeps the draft', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--taken-field&viewMode=story')
  const dialog = page.getByRole('dialog', { name: 'Add hash entry' })
  await expect(dialog.getByRole('alert')).toContainText('The field already exists')
  await expect(dialog.getByRole('textbox', { name: 'Field' })).toHaveValue('name')
  await expect(dialog.getByRole('textbox', { name: 'Value' })).toHaveValue('Meadow')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('gridcell').nth(1)).toHaveText('Forest')
})

test('studio / read-only key entries', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--read-only-entries&viewMode=story')
  const studio = page.locator('parker-studio')
  await expect(studio.getByRole('gridcell')).toHaveCount(4)
  await expect(studio.locator('main b', { hasText: 'Plain text' })).toHaveCount(0)
  await expect(studio.getByRole('button', { name: /^(Add entry|Edit|Delete)$/ })).toHaveCount(0)
  await studio.locator('[data-at="1:1"]').dblclick()
  const dialog = page.getByRole('dialog', { name: 'hash entry' })
  await expect(dialog.getByRole('textbox', { name: 'Value' })).toHaveValue(/long long $/)
  await expect(dialog.getByRole('button', { name: /^(Save|Delete)$/ })).toHaveCount(0)
})

for (const state of ['default', 'dark']) {
  test(`add record / ${state}`, async ({ page }) => {
    if (state === 'dark') await page.setViewportSize({ width: 360, height: 580 })
    await page.goto(`/iframe.html?id=parker-add-record--${state}&viewMode=story`)
    const dialog = page.getByRole('dialog', { name: 'Add record' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await expect(dialog.getByLabel('id', { exact: true })).toBeFocused()
    await dialog.getByLabel('name', { exact: true }).fill('Arbor')
    await expect(dialog.getByLabel('name mode')).toHaveValue('Value')
    await dialog.getByLabel('name mode').selectOption('Skip')
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await dialog.getByLabel('name mode').selectOption('Value')
    await expect(dialog.getByLabel('name', { exact: true })).toHaveValue('Arbor')
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeInViewport()
    expect(
      await dialog.locator('fieldset').evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add record' })).toBeFocused()
  })
}

for (const state of [
  'enum',
  'foreign-key',
  'boolean-switch',
  'date-picker',
  'timestamp',
  'integer',
  'decimal',
  'json',
  'text',
  'uuid',
  'array-values',
]) {
  test(`field editor / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-field-editor--${state}&viewMode=story`)
    const editor = page.locator('.field-editor')
    await expect(editor).toBeVisible()
    const validate = page.getByRole('button', { name: 'Validate' })
    const outcome = page.locator('output')
    switch (state) {
      case 'enum':
        await editor.getByRole('combobox').selectOption({ label: 'Active' })
        await expect(editor.locator('option:checked')).toHaveText('Active')
        break
      case 'foreign-key':
        await editor.getByText('Search teams').click()
        await editor.getByRole('button', { name: 'Next' }).click()
        await expect(editor.getByText('Team 21 (#21)')).toBeVisible()
        await editor.getByPlaceholder('Search teams').fill('engine')
        await editor.getByText('Engineering (#2)').click()
        await expect(editor.getByLabel('team_id')).toHaveValue('2')
        break
      case 'boolean-switch':
        await editor.getByRole('switch').click()
        await expect(editor.getByRole('switch')).not.toBeChecked()
        break
      case 'date-picker':
        await editor.locator('input[type=date]').fill('2026-03-21')
        break
      case 'timestamp':
        await editor.locator('input[type=datetime-local]').fill('2026-03-21T11:25')
        break
      case 'integer':
      case 'decimal':
        await editor.getByRole('textbox').fill(state === 'integer' ? '3.5' : '1.2.3')
        await validate.click()
        await expect(outcome).toHaveText('Invalid value')
        await editor.getByRole('textbox').fill('9007199254740993')
        break
      case 'json':
        await editor.locator('textarea').fill('{')
        await validate.click()
        await expect(outcome).toHaveText('Invalid value')
        await editor.locator('textarea').fill('{"id":9007199254740993}')
        await editor.getByRole('button', { name: 'Format JSON' }).click()
        await expect(editor.locator('textarea')).toHaveValue('{\n  "id": 9007199254740993\n}')
        break
      case 'text':
        await editor.locator('textarea').fill('line one\nline two')
        break
      case 'uuid':
        await editor.getByText('Generate UUID').click()
        await expect(editor.getByRole('textbox')).toHaveValue(/^[a-f0-9-]{36}$/)
        break
      case 'array-values':
        await editor.getByRole('button', { name: 'Remove' }).first().click()
        await editor.getByText('Add item').click()
        await editor.getByRole('textbox').last().fill('blue')
        await expect(editor.getByRole('textbox')).toHaveCount(2)
        break
    }
    await validate.click()
    await expect(outcome).toHaveText('Valid')
  })
}

test('uses the same editors for a new record, a saved edit and a duplicate', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-add-record--all-fields&viewMode=story')
  const dialog = page.getByRole('dialog')
  const status = dialog.getByLabel('status', { exact: true })
  const settings = dialog.getByLabel('settings', { exact: true })
  await expect(dialog.getByLabel('id mode', { exact: true })).toBeDisabled()
  await status.selectOption({ label: 'Draft' })
  await settings.fill('{invalid')
  await dialog.getByText('Save', { exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('settings')
  await page.keyboard.press('Escape')
  await page.getByLabel('Select row 1', { exact: true }).check()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(settings).toHaveValue(/dark/)
  await expect(dialog.getByLabel('settings mode')).toHaveValue('Skip')
  await status.selectOption({ label: 'Archived' })
  await dialog.getByText('Search teams').click()
  await dialog.getByText('Engineering (#2)').click()
  await dialog.getByText('Save', { exact: true }).click()
  await expect(page.getByRole('row').nth(1)).toContainText('Archived')
  await page.getByLabel('Select row 1', { exact: true }).check()
  await page.getByRole('button', { name: 'Duplicate' }).click()
  await expect(dialog.getByLabel('team_id', { exact: true })).toHaveValue('2')
  await expect(dialog.getByLabel('status mode')).toHaveValue('Value')
  await expect(dialog.getByLabel('id mode', { exact: true })).toHaveValue('Skip')
  await expect(settings).toHaveValue(/dark/)
})

for (const state of ['structure', 'mysql-structure', 'mariadb-structure']) {
  test(`studio / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const studio = page.locator('parker-studio')
    await expect(studio.getByRole('region', { name: 'Constraints' })).toContainText(
      'ON DELETE CASCADE',
    )
    const ddl = studio.locator('.structure pre')
    if (state === 'structure') {
      await expect(studio.getByText('RLS disabled')).toBeVisible()
      await expect(studio.getByText('No policies')).toBeVisible()
      await expect(ddl).toContainText('numeric(12,2)')
      await expect(ddl).toContainText('GENERATED ALWAYS AS IDENTITY')
      await expect(ddl).toContainText('CREATE INDEX projects_name_idx')
      await expect(ddl).not.toContainText('CREATE UNIQUE INDEX')
    } else {
      await expect(ddl).toContainText('ENGINE=InnoDB')
      await expect(studio.getByRole('table', { name: 'Columns' })).toContainText('AUTO_INCREMENT')
      await expect(studio.getByRole('region', { name: 'Indexes' })).toContainText(
        'projects_name_idx',
      )
      await expect(studio.getByRole('region', { name: 'Policies' })).toHaveCount(0)
      await expect(studio.getByRole('region', { name: 'Row level security' })).toHaveCount(0)
    }
    await studio.locator('[data-table]').filter({ hasText: 'teams' }).click()
    await studio.getByRole('button', { name: 'Structure', exact: true }).click()
    const references = studio.getByRole('region', { name: 'Referenced by' })
    if (state === 'mariadb-structure') {
      await expect(references).toContainText('Only the current database was searched.')
      expect(await references.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
      await references.getByRole('button', { name: 'Search other databases' }).click()
      await expect(references).toContainText('archive.projects')
      await expect(references).not.toContainText('current database')
    } else {
      await expect(references.getByRole('button', { name: 'public.projects' })).toBeVisible()
      await expect(references).not.toContainText('current database')
    }
    await references.getByRole('button', { name: 'public.projects' }).click()
    await expect(studio.getByText('Field Notes 1', { exact: true })).toBeVisible()
  })
}

for (const state of ['structure-loading', 'structure-loading-dark']) {
  test(`studio / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const studio = page.locator('parker-studio')
    // Known columns appear at once. Only the generation details are still loading.
    const columns = studio.getByRole('table', { name: 'Columns' })
    await expect(columns.getByRole('row', { name: /^id\b/ })).toContainText('PKNOT NULL')
    await expect(columns.getByRole('row', { name: /^id\b/ })).toContainText('…')
    const cards = studio.locator('.structure .card:not(.columns-card)')
    await expect(cards).toHaveCount(state === 'structure-loading' ? 6 : 4)
    for (const card of await cards.all()) {
      await expect(card.getByRole('status')).toHaveText('Loading')
      expect((await card.locator('.skeleton').boundingBox())?.height).toBeGreaterThan(60)
    }
  })
}

for (const state of ['structure', 'mariadb-structure']) {
  test(`studio / column names stay on one line in ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const table = page.locator('parker-studio').getByRole('table', { name: 'Columns' })
    await expect(table).toBeVisible()
    const heights = await table
      .getByRole('button')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height))
    expect(heights.length).toBeGreaterThan(3)
    expect(Math.max(...heights)).toBeLessThan(36)
    // Common types and flags fit too, so a regular pane needs no sideways scrolling.
    if (state === 'structure') return
    // The system font differs between platforms, so wider ones are checked as well.
    for (const font of ['system-ui', 'Arial', 'Verdana'])
      for (const text of ['varchar(255)', 'AUTO_INCREMENT']) {
        const lines = await table
          .getByRole('cell', { name: text, exact: true })
          .first()
          .evaluate((node, font) => {
            node.style.fontFamily = font
            const range = document.createRange()
            range.selectNodeContents(node)
            return range.getClientRects().length
          }, font)
        expect(lines, `${text} in ${font}`).toBe(1)
      }
  })
}

test('studio / large-catalog-structure', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--large-catalog-structure&viewMode=story')
  const studio = page.locator('parker-studio')
  await expect(studio.locator('.structure pre')).toContainText('ENGINE=InnoDB')
  const references = studio.getByRole('region', { name: 'Referenced by' })
  await expect(references).toContainText('reads every table')
  expect(await references.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  await references.getByRole('button', { name: 'Find references' }).click()
  await expect(references).toContainText('No entries')
  await expect(references).not.toContainText('reads every table')
})

for (const [state, text] of [
  ['default', '<b>Design</b>'],
  ['loading', 'Loading'],
  ['loading-dark', 'Loading'],
  ['empty', 'No rows'],
  ['error-state', 'Request failed'],
]) {
  test(`related row / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-related-row--${state}&viewMode=story`)
    const panel = page.getByRole('region', { name: 'Related row in teams' })
    await expect(panel).toContainText(text)
    const skeleton = panel.locator('.skeleton')
    if (state.startsWith('loading')) {
      await expect(panel.getByRole('status')).toHaveText('Loading')
      await expect(panel.locator('[aria-busy="true"]')).toBeVisible()
      await expect(skeleton).toBeVisible()
      await expect(skeleton.locator('div')).toHaveCount(2)
    } else {
      await expect(skeleton).toHaveCount(0)
      await expect(panel.locator('[aria-busy="true"]')).toHaveCount(0)
    }
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect(panel).toHaveCount(0)
  })
}

test('grid / foreign key keeps selection and virtual row offsets', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-grid--foreign-key&viewMode=story')
  const grid = page.getByRole('grid')
  await expect(grid.getByRole('img', { name: 'Foreign key to public.teams.id' })).toBeVisible()
  await expect(grid.getByLabel('Show related teams for row 3', { exact: true })).toHaveCount(0)
  await grid.getByLabel('Select row 1', { exact: true }).check()
  const toggle = (row: number) =>
    grid.getByLabel('Show related teams for row ' + row, { exact: true })
  await toggle(1).click()
  const panel = grid.getByRole('region')
  await expect(panel).toContainText('Design')
  await toggle(2).click()
  await expect(panel).toContainText('Engineering')
  await grid.evaluate((view) => {
    view.scrollTop = view.scrollHeight
  })
  await expect(grid.getByLabel('Select row 500')).toBeVisible()
  await grid.evaluate((view) => {
    view.scrollTop = 0
  })
  await expect(grid.getByLabel('Select row 1', { exact: true })).toBeChecked()
  await toggle(2).click()
  await expect(panel).toHaveCount(0)
  await toggle(1).press('Enter')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(toggle(1)).toBeFocused()
  // Only the trigger in the focused cell is a Tab stop.
  await expect(grid.locator('.resolve[tabindex="0"]')).toHaveCount(1)
  await page.keyboard.press('Shift+Tab')
  const cell = grid.locator('[data-at="0:3"]')
  await expect(cell).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(grid.locator('[data-at="1:3"]')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(toggle(2)).toBeFocused()
})

test('studio / read-only foreign key preview and navigation', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--foreign-key&viewMode=story')
  const panel = page.getByRole('region', { name: 'Related row in teams' })
  await expect(panel).toContainText('team_id → id')
  await expect(panel).toContainText('Design')
  await panel.getByRole('button', { name: 'Open table' }).click()
  await expect(page.getByRole('gridcell', { name: 'Engineering' })).toBeVisible()
  await expect(panel).toHaveCount(0)
})

test('studio / filters stay editable while the grid reloads', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--filters&viewMode=story')
  const panel = page.getByRole('region', { name: 'Filters' })
  const remove = panel.getByRole('button', { name: 'Remove filter' })
  await expect(remove).toBeDisabled()
  await panel.getByText('Add filter').click()
  await expect(panel.getByLabel('Filter connection')).toHaveValue('AND')
  await panel.getByLabel('Operator').first().selectOption('IS NOT NULL')
  const value = panel.getByRole('textbox')
  await value.fill('9999')
  await value.press('Enter')
  await expect(page.getByText('No rows match these filters')).toBeVisible()
  await expect(value).toBeFocused()
  await expect(page.getByRole('button', { name: 'Filter · 2' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await page.getByText('Clear filters', { exact: true }).click()
  await expect(page.getByRole('grid')).toBeVisible()
  await expect(remove).toBeDisabled()
  await expect(value).toHaveValue('')
  await panel.getByLabel('Operator').selectOption('IN')
  await value.fill('2, 4')
  await panel.getByText('Apply filters').click()
  await expect(page.getByText('1–2', { exact: true })).toBeVisible()
  await panel.getByText('Add filter').click()
  await remove.first().click()
  await expect(remove).toBeDisabled()
  await expect(panel.getByText('where', { exact: true })).toBeVisible()
  await expect(panel.getByLabel('Operator')).toHaveValue('=')
})

for (const state of ['filters', 'filters-dark']) {
  test('studio / operator icons in ' + state, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const operator = page.getByLabel('Operator')
    await expect(operator.locator('option svg[aria-hidden="true"]')).toHaveCount(14)
    const selected = operator.locator('selectedcontent svg')
    await expect(selected).toBeVisible()
    await operator.click()
    await expect(operator.locator('option[value="<>"] svg')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(operator).toBeVisible()
    await expect(operator.locator('option[value="<>"] svg')).toBeHidden()
    await operator.selectOption('IS EMPTY')
    await expect(selected).toHaveAttribute('stroke-dasharray', '2 4')
    await expect(page.getByRole('button', { name: 'Remove filter' })).toBeDisabled()
  })
}

test('studio / mixes OR and AND and promotes the first surviving condition', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--or-filters&viewMode=story')
  const panel = page.getByRole('region', { name: 'Filters' })
  const joins = panel.getByLabel('Filter connection')
  await expect(joins).toHaveValue('OR')
  await expect(page.getByText('1–2', { exact: true })).toBeVisible()
  await panel.getByText('Add filter').click()
  await panel.getByRole('textbox').last().fill('3')
  await panel.getByText('Apply filters').click()
  await expect(page.getByText('1–1', { exact: true })).toBeVisible()
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await joins.last().selectOption('OR')
  await panel.getByText('Apply filters').click()
  await expect(page.getByText('1–3', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Remove filter' }).first().click()
  await expect(joins).toHaveCount(1)
  await expect(joins).toHaveValue('OR')
  await expect(panel.getByText('where', { exact: true })).toBeVisible()
})

test('studio / searches column names and commits only the chosen column', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--column-picker&viewMode=story')
  const panel = page.getByRole('region', { name: 'Filters' })
  const column = panel.getByRole('button', { name: 'Column', exact: true })
  const search = panel.getByRole('combobox', { name: 'Search columns…' })
  const options = panel.getByRole('listbox').getByRole('option')
  await expect(search).toBeFocused()
  await expect(options.first()).toHaveAttribute('aria-selected', 'true')
  await expect(options.first()).toContainText('integer')
  await search.fill('integer')
  await expect(panel.getByText('No columns found')).toBeVisible()
  await search.fill('AT')
  await expect(options).toHaveCount(2)
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect(column).toHaveText('created_at')
  await expect(column).toBeFocused()
  await column.click()
  await expect(search).toHaveValue('')
  await search.press('Escape')
  await expect(column).toHaveAttribute('aria-expanded', 'false')
  await expect(column).toHaveText('created_at')
  await column.click()
  await options.filter({ hasText: 'name' }).click()
  await panel.getByPlaceholder('Value').fill('Atlas 2')
  await panel.getByText('Apply filters').click()
  await expect(page.getByText('1–1', { exact: true })).toBeVisible()
  await expect(column).toHaveText('name')
})

test('studio / selects enum filters and switches value editors', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--enum-filter&viewMode=story')
  const panel = page.getByRole('region', { name: 'Filters' })
  const values = panel.getByLabel('Value', { exact: true })
  const op = panel.getByLabel('Operator')
  const apply = panel.getByText('Apply filters')
  await expect(values.locator('option')).toHaveText([
    'Choose a value',
    'Active',
    'Draft',
    'Archived',
  ])
  await values.selectOption('Draft')
  await apply.click()
  await expect(page.getByRole('gridcell').first()).toHaveText('2')
  await expect(values).toHaveValue('Draft')
  await op.selectOption('IN')
  await expect(values).toHaveValues(['Draft'])
  await values.selectOption(['Active', 'Archived'])
  await apply.click()
  await expect(page.getByRole('gridcell').first()).toHaveText('1')
  await expect(page.getByText('Juniper 3', { exact: true })).toBeVisible()
  await expect(page.getByText('Atlas 2', { exact: true })).toHaveCount(0)
  await op.selectOption('IS NULL')
  await expect(values).toBeHidden()
  await op.selectOption('LIKE')
  await expect(panel.getByRole('textbox')).toBeVisible()
  await op.selectOption('=')
  await expect(values).toHaveValue('Active')
  await panel.getByRole('button', { name: 'Column', exact: true }).click()
  await panel.getByRole('option', { name: /owner/ }).click()
  await expect(panel.getByRole('textbox')).toHaveValue('')
})

test('studio / keeps filter fields aligned as the panel resizes', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--wrapped-filters&viewMode=story')
  const studio = page.locator('parker-studio')
  const rows = studio.locator('.filter-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.first().locator('.enum-filter[multiple]')).toBeVisible()
  for (const [width, lines] of [
    [1100, 1],
    [750, 2],
    [600, 2],
    [490, 3],
    [375, 3],
    [320, 4],
  ]) {
    await studio.evaluate((node, width) => {
      node.style.maxWidth = width + 'px'
    }, width)
    const geometry = await rows.evaluateAll((items) =>
      items.map((row) => {
        const fields = Array.from(row.children, (node) => node.getBoundingClientRect())
        return {
          positions: fields.map((box) => box.left),
          lines: new Set(fields.map((box) => box.top)).size,
          removeTop: fields[4].top,
          firstTop: fields[0].top,
        }
      }),
    )
    expect(geometry[0].positions).toEqual(geometry[1].positions)
    for (const row of geometry) {
      expect(row.lines, 'studio width ' + width).toBe(lines)
      expect(row.removeTop).toBe(row.firstTop)
    }
    const panel = studio.locator('.filters')
    expect(
      await panel.evaluate((node) =>
        [node, ...node.querySelectorAll('.filter-conditions, .filter-row, .filter-actions')].every(
          (el) => el.scrollWidth <= el.clientWidth,
        ),
      ),
    ).toBe(true)
    await expect(panel.getByText('Apply filters')).toBeInViewport({ ratio: 1 })
  }
})

test('studio / inline draft and discard', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--inline-draft&viewMode=story')
  await expect(page.getByText('Pending title')).toBeVisible()
  await page.getByText('Discard changes').click()
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await expect(page.getByText('Save changes')).toBeHidden()
})

test('studio / headers wrap as whole groups', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--tables&viewMode=story')
  const head = page.locator('.rail-head')
  const actions = page.locator('.toolbar .actions')
  await expect(actions.getByRole('button', { name: 'Refresh data' })).toBeEnabled()
  const rows = (selector: string) =>
    page.locator(selector).evaluateAll(
      (nodes) =>
        new Set(
          nodes.map((node) => {
            const box = node.getBoundingClientRect()
            return Math.round(box.top + box.height / 2)
          }),
        ).size,
    )
  let wrapped = 0
  for (const width of [1280, 1000, 930, 900, 860, 820, 760, 720, 640]) {
    await page.setViewportSize({ width, height: 700 })
    expect(await rows('.rail-head > :not(.grow)'), `sidebar at ${width}`).toBe(1)
    expect(await rows('.toolbar .actions > button'), `actions at ${width}`).toBe(1)
    expect(await head.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    if ((await rows('.toolbar > button, .toolbar > .actions')) > 1) wrapped++
  }
  expect(wrapped).toBeGreaterThan(0)
  await expect(head.getByRole('button', { name: 'SQL console' })).toBeVisible()
})

test('studio / inline typed editors', async ({ page }) => {
  const dialog = page.getByRole('dialog')
  await page.goto('/iframe.html?id=parker-studio--inline-enum&viewMode=story')
  await dialog.getByLabel('status').selectOption('Archived')
  await dialog.getByText('Stage change').click()
  await expect(page.getByRole('gridcell').nth(2)).toHaveText('Archived')
  await expect(page.getByText('Changed rows: 1')).toBeVisible()
  await page.goto('/iframe.html?id=parker-studio--inline-date&viewMode=story')
  await expect(dialog.locator('input[type=date]')).toHaveValue('2026-03-01')
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
})

test('studio / multiple results', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--multiple-results&viewMode=story')
  const output = page.locator('.output')
  await expect(output.getByRole('gridcell')).toHaveText('1')
  await expect(page.locator('.parameters')).toBeVisible()
  await expect(page.locator('.preferences')).toContainText('Font size')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'History' })).toContainText('SELECT missing')
  await page.keyboard.press('Escape')
  await expect(output).toContainText('Rows: 1')
  await output.getByText('Statement SQL').click()
  await expect(output.locator('code')).toHaveText('SELECT 1')
  await output.getByText('Query 2 · Error').click()
  await expect(output).toContainText('Statement · 1 ms')
  await expect(output).not.toContainText('Rows:')
  await expect(output.locator('code')).toHaveText('SELECT missing')
  await expect(output).toContainText('Unknown column: missing')
  await output.getByText('Query 3').click()
  await expect(output.getByText('Request SQL')).toBeVisible()
  await expect(output.getByRole('gridcell')).toHaveText('2')
  await expect(output.getByLabel('Select row 1')).not.toBeChecked()
  await output.getByText('Query 1').click()
  await expect(output.getByLabel('Select row 1')).toBeChecked()
  await output.getByText('Export').click()
  await expect(page.getByLabel('Scope')).toHaveValue('Selected rows')
  await expect(page.getByText('Copy CSV')).toBeEnabled()
  await expect(page.getByText('Copy JSON')).toBeEnabled()
})

test('studio / index editor', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--index-editor&viewMode=story')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Index name').fill('projects_lookup')
  await dialog.getByLabel('Available column').selectOption('id')
  await dialog.getByRole('button', { name: 'Add column' }).click()
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toContainText('CREATE INDEX "projects_lookup"')
  await dialog.getByText('Back to form').click()
  await dialog.getByText('Remove', { exact: true }).filter({ visible: true }).click()
  await expect(dialog.getByLabel('Available column').locator('option[value="id"]')).toHaveCount(1)
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

for (const state of ['cell-tools', 'cell-tools-dark', 'read-only']) {
  test(`studio / cell buttons / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const cells = page.getByRole('gridcell')
    const edit = page.getByRole('button', { name: 'Edit cell', exact: true })
    const copy = page.getByRole('button', { name: 'Copy cell value', exact: true })
    await cells.nth(1).hover()
    await expect(edit).toHaveCount(state === 'read-only' ? 0 : 1)
    await expect(page.locator('.cell-tools')).toHaveCSS('opacity', '1')
    const [cell, box] = [await cells.nth(1).boundingBox(), await copy.boundingBox()]
    if (!cell || !box) throw Error('Missing layout')
    expect(box.x + box.width).toBeLessThanOrEqual(cell.x + cell.width)
    expect(box.y).toBeGreaterThanOrEqual(cell.y)
    expect(box.y + box.height).toBeLessThanOrEqual(cell.y + cell.height)
    // Primary keys can only be copied.
    await cells.first().hover()
    await expect(copy).toHaveCount(1)
    await expect(edit).toHaveCount(0)
    await page.mouse.move(0, 0)
    await expect(page.locator('.cell-tools')).toHaveCSS('opacity', '0')
  })
}

for (const state of ['cell-tools', 'read-only']) {
  test(`studio / cell keyboard / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const cells = page.getByRole('gridcell')
    await expect(cells.first()).toBeVisible()
    await cells.first().focus()
    await page.keyboard.press('ArrowRight')
    await expect(cells.nth(1)).toBeFocused()
    await expect(page.locator('[data-at][tabindex="0"]')).toHaveCount(1)
    await page.keyboard.press('Enter')
    // Writable tables open the inline editor, read-only ones the record form.
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('.inline-editor')).toHaveCount(state === 'read-only' ? 0 : 1)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(cells.nth(1)).toBeFocused()
  })
}

test('studio / cell clipboard and protected key', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--cell-clipboard&viewMode=story')
  const paste = page.getByRole('button', { name: 'Paste', exact: true })
  await expect(paste).toBeEnabled()
  await page.keyboard.press('Escape')
  await page.getByRole('gridcell').first().click({ button: 'right' })
  await expect(paste).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeEnabled()
})

test('studio / constraint editor', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--constraint-editor&viewMode=story')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Constraint type').selectOption('CHECK')
  await dialog.getByLabel('Column name').selectOption('id')
  await dialog.getByLabel('Comparison').selectOption('>')
  await dialog.getByLabel('Numeric value').fill('0')
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toContainText('ADD CHECK ("id" > 0)')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

test('studio / column editor', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--change-column&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Data type')).toContainText('Keep current: character varying(80)')
  await expect(dialog.getByLabel('Nullable')).not.toBeChecked()
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.getByRole('alert')).toHaveText('Nothing was changed.')
  await dialog.getByLabel('Data type').selectOption('TEXT')
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toContainText('ALTER COLUMN "name" TYPE TEXT')
  await expect(dialog.getByText('Confirm change')).toBeDisabled()
  await dialog.getByText('Back to form').click()
  // The neighboring change keeps its own form.
  await dialog.getByLabel('Change').selectOption('Rename column')
  await expect(dialog.getByLabel('Current name')).toBeVisible()
  await dialog.getByLabel('Change').selectOption('Change column')
  await expect(dialog.getByLabel('Data type')).toHaveValue('TEXT')
})

test('studio / drop column review', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/iframe.html?id=parker-studio--drop-column&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Column name')).toHaveValue('owner')
  await expect(dialog.getByText('character varying(80)')).toBeVisible()
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toHaveText(
    'ALTER TABLE "public"."projects" DROP COLUMN "owner"',
  )
  await expect(dialog.getByText('permanently deletes the column')).toBeVisible()
  await expect(dialog.getByText('Confirm change')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await expect(dialog.getByText('Confirm change')).toBeEnabled()
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

test('studio / drop constraint review', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/iframe.html?id=parker-studio--drop-constraint&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Change')).toHaveValue('Drop constraint')
  await expect(dialog.getByLabel('Constraint to drop')).toHaveValue('projects_pkey · PRIMARY KEY')
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toHaveText(
    'ALTER TABLE "public"."projects" DROP CONSTRAINT "projects_pkey"',
  )
  await expect(dialog.getByText('Removes PRIMARY KEY projects_pkey')).toBeVisible()
  await expect(dialog.getByText('cannot edit or delete rows')).toBeVisible()
  await expect(dialog.getByText('Confirm change')).toBeDisabled()
  await dialog.getByLabel('I understand what will be removed').check()
  await expect(dialog.getByText('Confirm change')).toBeEnabled()
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await dialog.getByText('Back to form').click()
  // The neighboring changes keep their own forms.
  await dialog.getByLabel('Change').selectOption('Drop index')
  await dialog.getByLabel('Index to drop').selectOption({ index: 1 })
  await expect(dialog.getByText('Use Drop constraint.')).toBeVisible()
  await dialog.getByLabel('Change').selectOption('Add constraint')
  await dialog.getByLabel('Constraint type').selectOption('FOREIGN KEY')
  await dialog.getByLabel('On delete').selectOption('CASCADE')
  await expect(dialog.getByText('also deletes or changes')).toBeVisible()
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

test('studio / snippet folders', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--snippets&viewMode=story')
  await expect(page.locator('.cm-content')).toHaveText('SELECT 42')
  const folder = page.getByRole('combobox', { name: 'Folder name' })
  await folder.selectOption('Empty')
  const item = page.getByRole('button', { name: 'Reports/sample.sql' })
  await expect(item).toHaveCount(0)
  await folder.selectOption('')
  await expect(item).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete folder and its snippets' })).toBeDisabled()
})

for (const [state, total] of [
  ['count-total', 'of 240'],
  ['count-total-narrow', 'of 240'],
  ['count-pending', 'of …'],
  ['count-failed', 'of ?'],
]) {
  test(`studio / row count / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const footer = page.locator('.pagination')
    await expect(footer.getByText(total, { exact: true })).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
    await footer.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(footer.getByText('51–100', { exact: true })).toBeVisible()
    await expect(footer.getByText(total, { exact: true })).toBeVisible()
    expect(await footer.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  })
}

test('studio / paging', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--paging&viewMode=story')
  const limit = page.getByLabel('Limit', { exact: true })
  const offset = page.getByLabel('Offset', { exact: true })
  const apply = page.getByRole('button', { name: 'Apply', exact: true })
  await expect(limit).toHaveValue('50')
  await expect(offset).toHaveValue('0')
  for (const [take, skip] of [
    ['0', '0'],
    ['100001', '0'],
    ['2', '-1'],
    ['2', '0.5'],
    ['', '0'],
  ]) {
    await limit.fill(take)
    await offset.fill(skip)
    await apply.click()
    await expect(apply).toBeVisible()
  }
  await limit.fill('7')
  await offset.fill('238')
  await apply.click()
  await expect(page.getByText('239–240')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await page.getByText('Refresh data').click()
  await expect(page.getByText('239–240')).toBeVisible()
  await page.getByText('Previous', { exact: true }).click()
  await expect(page.getByText('232–238')).toBeVisible()
})

test('studio / generated column after table rename', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--generated-column&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Generated expression')).toHaveValue('id * 2')
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toContainText('RENAME TO "portfolio";')
  await expect(dialog.locator('pre')).toContainText('GENERATED ALWAYS AS ("id" * 2) STORED')
  await dialog.getByText('Back to form').click()
  await expect(dialog.getByLabel('Table name')).toHaveValue('portfolio')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

test('studio / filtered view review and cancellation', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--filtered-view&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Comparison value')).toHaveValue('1')
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toContainText('WHERE')
  await expect(dialog.getByText('Confirm change')).toBeDisabled()
  await dialog.getByText('Back to form').click()
  await expect(dialog.getByLabel('Comparison value')).toHaveValue('1')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

test('studio / removing a view filter requires review', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--view-definition&viewMode=story')
  const dialog = page.getByRole('dialog')
  const editor = dialog.getByLabel('Edit SELECT')
  await expect(editor).toHaveValue(/WHERE id = 1/)
  await editor.fill('SELECT id, name FROM public.items')
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.getByText(/Previously hidden rows/)).toBeVisible()
  await expect(dialog.locator('pre:visible').first()).toContainText('WHERE id = 1')
  await expect(dialog.locator('pre').last()).toContainText('CREATE OR REPLACE VIEW')
  const confirm = dialog.getByText('Confirm change')
  await expect(confirm).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await expect(confirm).toBeEnabled()
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

for (const action of ['drop', 'truncate']) {
  test(`studio / ${action} review`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${action}-table&viewMode=story`)
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('pre')).toContainText(action.toUpperCase() + ' TABLE')
    await expect(dialog.getByText('Confirm change')).toBeDisabled()
    await dialog.getByRole('checkbox').check()
    await expect(dialog.getByText('Confirm change')).toBeEnabled()
    await dialog.getByText('Cancel').click()
    await expect(page.getByText('Alter table', { exact: true })).toBeVisible()
  })
}

for (const [state, name, options] of [
  [
    'tools-menu',
    'Tools',
    ['Open database schema', 'Database schema SQL', 'Reload database', 'Reset studio state'],
  ],
  [
    'tools-menu-dark',
    'Tools',
    ['Open database schema', 'Database schema SQL', 'Reload database', 'Reset studio state'],
  ],
  ['selected-rows', 'Download rows', ['CSV', 'JSON', 'XLSX']],
  ['selected-rows-narrow', 'Download rows', ['CSV', 'JSON', 'XLSX']],
] as const) {
  test(`studio / menu / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const menu = page.getByRole('dialog', { name, exact: true })
    const anchor = page.getByRole('button', { name, exact: true })
    await expect(menu.getByRole('button')).toHaveText([...options])
    await expect(menu).toBeInViewport({ ratio: 1 })
    await anchor.click()
    await expect(menu).toHaveCount(0)
    await anchor.click()
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await anchor.click()
    await expect(menu).toBeVisible()
    await page.getByText('Tables (2)').click()
    await expect(menu).toHaveCount(0)
  })
}

for (const state of ['settings-menu', 'settings-menu-dark']) {
  test(`studio / ${state}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const menu = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(menu).toBeInViewport({ ratio: 1 })
    await expect(menu.getByRole('button')).toHaveCount(0)
    await expect(menu.getByRole('switch')).toHaveCount(4)
    const count = menu.getByRole('switch', { name: 'Show total row count' })
    await expect(count).toHaveAccessibleDescription('Can be slow on large tables.')
    expect(await menu.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    const compact = menu.getByRole('switch', { name: 'Compact rows' })
    await compact.check()
    await count.press('Space')
    // Both changes apply together, once the menu closes.
    await page.getByText('Tables (2)').click()
    await expect(menu).toHaveCount(0)
    await expect(page.getByRole('row').first()).toHaveCSS('height', '28px')
    await expect(page.getByText('of 240')).toBeVisible()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(compact).toBeChecked()
    await expect(count).toBeChecked()
  })
}

test('studio / schema SQL', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--schema-sql&viewMode=story')
  const sql = page.getByRole('dialog').locator('pre')
  await expect(sql).toContainText('CREATE INDEX projects_name_idx')
  await expect(sql).toContainText('CREATE TABLE "public"."teams"')
  await expect(sql).not.toContainText('INSERT INTO')
  await page.getByText('Open as new draft').click()
  await expect(page.getByLabel('Editor', { exact: true }).first()).toHaveValue(/CREATE TABLE/)
})

test('studio / selected tables review and reset', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--drop-selected&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('pre')).toContainText('DROP TABLE "public"."teams"')
  await expect(dialog.getByText('Confirm change')).toBeDisabled()
  await dialog.getByText('Cancel').click()
  await expect(page.locator('.bar strong').filter({ hasText: 'Tables (2)' })).toBeVisible()
  await page.getByText('Clear selection', { exact: true }).click()
  await expect(page.locator('.list input:checked')).toHaveCount(0)
})

test('studio / uneven CSV preview and review', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--create-from-csv&viewMode=story')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Table name')).toHaveValue('stock')
  await expect(dialog.getByRole('alert')).toContainText('field count: 1')
  await expect(dialog.getByText('column_3 TEXT')).toBeVisible()
  await expect(dialog.getByText('north, west')).toBeVisible()
  await dialog.getByText('Preview SQL').click()
  await expect(dialog.locator('pre')).toContainText('"quantity" INTEGER')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toHaveCount(0)
})

test('studio / disk usage', async ({ page }) => {
  await page.goto('/iframe.html?id=parker-studio--disk-usage&viewMode=story')
  await expect(page.locator('[data-table] small')).toHaveText(['32 KiB', '0 B'])
})

for (const [state, selectable] of [
  ['tables', 2],
  ['narrow-dark', 2],
  ['disk-usage', 2],
  ['drop-selected', 2],
  ['long-table-names', 2],
  ['long-table-names-narrow', 2],
] as const)
  test(`studio / table list fits the sidebar in ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto(`/iframe.html?id=parker-studio--${state}&viewMode=story`)
    const list = page.locator('aside .list')
    await expect(list.locator('input[type=checkbox]')).toHaveCount(selectable)
    if (state.startsWith('long') || state === 'disk-usage')
      await expect(list.locator('[data-table] small')).toHaveCount(2)
    if (state === 'drop-selected') await page.getByRole('dialog').getByText('Cancel').click()
    expect(
      await list.evaluate((node) => ({
        overflow: node.scrollWidth - node.clientWidth,
        scrolled: node.scrollLeft,
      })),
    ).toEqual({ overflow: 0, scrolled: 0 })
    if (state.startsWith('long'))
      for (const name of await list.locator('[data-table*="_"] span').all()) {
        await expect(name).toHaveCSS('text-overflow', 'ellipsis')
        expect(await name.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
      }
  })
