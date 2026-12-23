import { expect, type Locator, type Page, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
})
const at = (page: Page, row: number, column: number) => page.locator(`[data-at="${row}:${column}"]`)
/** Whether nothing, such as the sticky header or row numbers, covers any corner of the cell. */
const uncovered = (cell: Locator) =>
  cell.evaluate((node) => {
    const { left, right, top, bottom } = node.getBoundingClientRect()
    const root = node.getRootNode()
    if (!(root instanceof ShadowRoot)) return `detached under ${root.nodeName}`
    return [left + 2, right - 3].every((x) =>
      [top + 2, bottom - 3].every((y) => node.contains(root.elementFromPoint(x, y))),
    )
  })
async function expectCell(page: Page, row: number, column: number) {
  const cell = at(page, row, column)
  await expect(cell).toBeFocused()
  await expect(cell).toHaveAttribute('tabindex', '0')
  await expect(page.locator('[data-at][tabindex="0"]')).toHaveCount(1)
  await expect.poll(() => uncovered(cell)).toBe(true)
}

test('arrow, Home, End and page keys move within the loaded page', async ({ page }) => {
  // Small enough that rows and columns have to scroll.
  await page.setViewportSize({ width: 700, height: 420 })
  const press = (key: string) => page.keyboard.press(key)
  const grid = page.getByRole('grid')
  await expect(grid).toHaveAttribute('aria-rowcount', '51')
  await at(page, 0, 0).focus()
  await press('ArrowUp')
  await press('ArrowLeft')
  await expectCell(page, 0, 0)
  await press('ArrowRight')
  await press('ArrowDown')
  await expectCell(page, 1, 1)
  await press('End')
  await expectCell(page, 1, 5)
  await press('ArrowRight')
  await expectCell(page, 1, 5)
  await press('Home')
  await expectCell(page, 1, 0)
  await press('Control+End')
  await expectCell(page, 49, 5)
  await press('ArrowDown')
  await press('PageDown')
  await expectCell(page, 49, 5)
  await press('Meta+Home')
  await expectCell(page, 0, 0)
  await press('PageDown')
  const row = () =>
    grid.evaluate((node) =>
      Number(
        (node.getRootNode() as ShadowRoot).activeElement?.getAttribute('data-at')?.split(':')[0],
      ),
    )
  const step = await row()
  expect(step).toBeGreaterThan(1)
  expect(step).toBeLessThan(12)
  for (let i = 0; i < 3; i++) await press('PageDown')
  await expectCell(page, step * 4, 0)
  await press('PageUp')
  await expectCell(page, step * 3, 0)
  for (let i = 0; i < 12; i++) await press('ArrowDown')
  await expectCell(page, step * 3 + 12, 0)
  // Modified keys belong to the browser.
  for (const key of ['Shift+ArrowDown', 'Alt+ArrowDown', 'Control+ArrowDown']) await press(key)
  await expect(at(page, step * 3 + 12, 0)).toBeFocused()
  await expect(page.getByText('1–50')).toBeVisible()
})

test('the focused cell survives scrolling and repaints', async ({ page }) => {
  const grid = page.getByRole('grid')
  await at(page, 1, 1).click()
  await grid.evaluate((node) => {
    node.scrollTop = node.scrollHeight
  })
  await expect(at(page, 49, 0)).toBeVisible()
  await expect(at(page, 1, 1)).toBeFocused()
  await expect(at(page, 1, 1)).not.toBeInViewport()
  await page.keyboard.press('ArrowDown')
  await expectCell(page, 2, 1)
})

test('the cells are one Tab stop and keep their controls reachable', async ({ page }) => {
  const press = (key: string) => page.keyboard.press(key)
  const check = (row: number) => page.getByLabel(`Select row ${row}`, { exact: true })
  // Before the grid takes focus, its Tab stop follows the scroll position.
  await page.getByRole('grid').evaluate((node) => {
    node.scrollTop = 360
  })
  await expect(at(page, 10, 0)).toHaveAttribute('tabindex', '0')
  await at(page, 11, 1).click()
  await press('Tab')
  await expect(page.getByRole('button', { name: 'Edit cell' })).toBeFocused()
  // Keys aimed at a control in a cell stay with it. The browser scrolls the grid for this one.
  const grid = page.getByRole('grid')
  await grid.evaluate((node) => {
    node.addEventListener('scrollend', () => node.setAttribute('data-scrolled', ''), { once: true })
  })
  await press('ArrowDown')
  await expect(grid).toHaveAttribute('data-scrolled')
  await expect(page.getByRole('button', { name: 'Edit cell' })).toBeFocused()
  // A hovered cell takes the buttons, so the pointer leaves the grid.
  await page.mouse.move(0, 0)
  await press('Tab')
  await press('Tab')
  await expect(page.locator('[data-at]:focus, input[data-row]:focus')).toHaveCount(0)
  // A repaint while focus is elsewhere keeps the Tab order.
  await grid.evaluate((node) => node.dispatchEvent(new Event('scroll')))
  await press('Shift+Tab')
  await press('Shift+Tab')
  await press('Shift+Tab')
  await expectCell(page, 11, 1)
  await press('Shift+Tab')
  await expect(check(12)).toBeFocused()
  await press('Space')
  await expect(check(12)).toBeChecked()
  await expect(check(12)).toBeFocused()
  await press('Tab')
  await expectCell(page, 11, 1)
})

test('Enter and F2 edit a cell and focus returns to it', async ({ page }) => {
  const press = (key: string) => page.keyboard.press(key)
  const dialog = page.getByRole('dialog')
  const editor = dialog.locator('textarea')
  // A primary key cannot be edited inline, so this opens the record form like a double-click.
  await at(page, 0, 0).focus()
  await press('Enter')
  await expect(dialog.getByRole('textbox', { name: 'name', exact: true })).toBeVisible()
  await press('Escape')
  await expectCell(page, 0, 0)
  await press('ArrowRight')
  await press('Enter')
  await expect(editor).toHaveValue('Field Notes 1')
  // The arrows move the text cursor while editing.
  await press('ArrowRight')
  await press('Escape')
  await expectCell(page, 0, 1)
  await press('F2')
  await editor.fill('Changed')
  await press('Enter')
  await expect(dialog).toHaveCount(0)
  await expectCell(page, 0, 1)
  // Pending drafts block leaving, but not editing another cell.
  await press('ArrowDown')
  await press('Enter')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expectCell(page, 1, 1)
  await press('F2')
  await editor.fill('Second')
  await dialog.getByRole('button', { name: 'Stage change' }).click()
  await expectCell(page, 1, 1)
  await expect(page.getByText('Changed rows: 2')).toBeVisible()
  // Primary keys cannot be edited inline, and drafts keep the record form closed.
  await press('ArrowLeft')
  await press('Enter')
  await expect(dialog).toHaveCount(0)
})

test('staging a change does not take back focus that has moved on', async ({ page }) => {
  const dialog = page.getByRole('dialog')
  await at(page, 0, 1).focus()
  await page.keyboard.press('F2')
  await dialog.locator('textarea').fill('Changed')
  // An arrow key that arrives before the dialog has reported that it closed.
  await dialog.getByRole('button', { name: 'Stage change' }).evaluate(async (node: HTMLElement) => {
    const root = node.getRootNode() as ShadowRoot
    node.click()
    // The change is staged in a microtask, and the close event follows as a task.
    await new Promise<void>((done) => queueMicrotask(done))
    root.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    )
    await new Promise((done) => setTimeout(done, 100))
  })
  await expectCell(page, 1, 1)
})

test('focus returns to the cell after a resize behind the record form', async ({ page }) => {
  await at(page, 0, 0).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  // Makes the grid repaint, which replaces the cell that opened the form.
  const cell = await at(page, 0, 0).elementHandle()
  await page.setViewportSize({ width: 900, height: 500 })
  await expect.poll(() => cell?.evaluate((node) => node.isConnected)).toBe(false)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expectCell(page, 0, 0)
})

test('result grids navigate and the shortcuts dialog lists the keys', async ({ page }) => {
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Move between grid cells')
  await expect(dialog).toContainText('Enter / F2')
  await page.keyboard.press('Escape')
  await page.getByText('SQL console', { exact: true }).click()
  await expect(page.locator('.cm-content')).toBeVisible()
  await page.getByText('Run', { exact: true }).click()
  const output = page.locator('.output')
  await output.locator('[data-at="0:0"]').click()
  await page.keyboard.press('End')
  await expect(output.locator('[data-at][tabindex="0"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
})
