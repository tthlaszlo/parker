import { expect, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page.getByText('Structure', { exact: true }).waitFor()
})

test('keeps language, selection, dialogs and lazy editors local to each instance', async ({
  page,
}) => {
  await page.locator('parker-studio').evaluate((node) => {
    const original = node as ParkerStudio
    if (!original.config) throw Error('Missing fixture')
    const second = document.createElement('parker-studio')
    second.id = 'second'
    second.config = {
      ...original.config,
      locale: 'de-DE',
      labels: {
        browse: 'Durchsuchen',
        console: 'Konsole',
        tables: 'Tabellen · {count}',
        searchTables: 'Tabellen suchen',
        selectRow: 'Zeile {row} auswählen',
        selected: { one: '{count} Zeile', other: '{count} Zeilen' },
        export: 'Exportieren',
        exportRows: { one: '{count} Zeile exportieren', other: '{count} Zeilen exportieren' },
        scope: 'Umfang',
        filteredRows: 'Alle gefilterten Zeilen',
        cancel: 'Abbrechen',
        importRows: 'Bis zu {count} Zeilen',
        selectCsv: 'CSV auswählen',
        dismiss: 'Schließen',
        createTable: 'Tabelle erstellen',
        tableName: 'Tabellenname',
        previewSql: 'SQL anzeigen',
        invalidDefault: 'Ungültig für {type}',
        editor: 'Abfrage',
        run: 'Ausführen',
        invalidJson: 'Ungültiges JSON',
        defaultBindings: 'Standard',
        keybindings: 'Tastatur',
        saveSnippet: 'Speichern',
        snippetName: 'Ordner/Name',
      },
    }
    original.after(second)
  })
  const en = page.locator('parker-studio').first()
  const de = page.locator('#second')
  const click = (name: string) => de.getByRole('button', { name, exact: true }).click()
  await expect(en.locator('.studio')).toHaveAttribute('lang', 'en')
  await expect(de.locator('.studio')).toHaveAttribute('lang', 'de-DE')
  await expect(de.getByText('Tabellen · 2')).toBeVisible()
  await expect(de.getByLabel('Tabellen suchen')).toBeVisible()
  await expect(de.getByText('Refresh data')).toBeVisible()
  await en.getByLabel('Select row 1', { exact: true }).check()
  for (const n of [1, 2]) {
    await de.getByLabel(`Zeile ${n} auswählen`).check()
    const rows = n === 1 ? '1 Zeile' : '2 Zeilen'
    await expect(de.getByText(rows, { exact: true })).toBeVisible()
    await click('Exportieren')
    await expect(de.getByRole('dialog', { name: `${rows} exportieren` })).toBeVisible()
    await expect(de.getByLabel('Umfang')).toContainText('Alle gefilterten Zeilen')
    await click('Abbrechen')
  }
  await expect(en.getByText('1 selected')).toBeVisible()
  await en.getByText('Export', { exact: true }).click()
  await expect(en.getByRole('dialog', { name: 'Export 1 row' })).toBeVisible()
  await en.getByText('Cancel').click()
  await click('Import')
  const dialog = de.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName('Bis zu 1.000 Zeilen')
  await dialog.getByRole('button', { name: 'Import' }).click()
  await expect(de.getByRole('alert')).toContainText('CSV auswählen')
  await click('Schließen')
  await click('Tabelle erstellen')
  await dialog.getByLabel('Tabellenname').fill('notes')
  await dialog.getByLabel('Default').fill('invalid')
  await click('SQL anzeigen')
  await expect(dialog.getByRole('alert')).toHaveText('Ungültig für INTEGER')
  await click('Abbrechen')
  await click('Konsole')
  await expect(de.locator('.cm-content')).toHaveAccessibleName('Abfrage')
  await expect(de.getByLabel('Tastatur')).toContainText('Standard')
  await click('Speichern')
  await dialog.getByLabel('Ordner/Name').fill('demo')
  await click('Save')
  await de.getByLabel('Parameters (JSON)').fill('[')
  await click('Ausführen')
  await expect(de.getByRole('alert')).toContainText('Ungültiges JSON')
  await en.getByText('Console').click()
  await expect(en.locator('.cm-content')).toHaveAccessibleName('Editor')
  await expect(en.getByLabel('Snippets', { exact: true })).not.toContainText('demo')
  await expect(de.getByRole('button', { name: 'Ausführen' })).toBeVisible()
})

test('localizes key controls and errors without changing commands or values', async ({ page }) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const fixture: Record<string, unknown> = {
      SCAN: ['0', ['sample']],
      TYPE: 'string',
      GET: 'TTL',
      TTL: 12345,
    }
    ;(node as ParkerStudio).config = {
      dialect: 'redis',
      locale: 'de',
      labels: {
        ttl: 'Ablauf',
        expiry: 'Noch {count} Sekunden',
        invalidExpiry: 'Ungültige Zeit',
        seconds: 'Sekunden',
        noKeys: 'Keine Schlüssel',
      },
      commandFn: async ([command]) => fixture[command],
    }
  })
  await expect(studio.locator('pre')).toHaveText('TTL')
  await expect(studio.getByText('Noch 12.345 Sekunden')).toBeVisible()
  await studio.getByRole('button', { name: 'Ablauf' }).click()
  await studio.getByLabel('Sekunden', { exact: true }).fill('0')
  await studio.getByText('Save').click()
  await expect(studio.getByRole('alert')).toContainText('Ungültige Zeit')
  await studio.evaluate((node) => {
    const element = node as ParkerStudio
    if (element.config) element.config = { ...element.config, commandFn: async () => ['0', []] }
  })
  await expect(studio.getByText('Keine Schlüssel')).toBeVisible()
})

for (const mode of ['light', 'dark'] as const) {
  test(`wraps long labels and preserves keyboard access in ${mode} mode`, async ({ page }) => {
    const studio = page.locator('parker-studio')
    const long = 'ReviewAllAvailableDatabaseObjectsBeforeMakingChanges'.repeat(2)
    await studio.evaluate(
      (node, { mode, long }) => {
        const element = node as ParkerStudio
        element.style.width = '480px'
        if (element.config)
          element.config = {
            ...element.config,
            theme: { mode },
            labels: {
              browse: long,
              createTable: long,
              addRecord: long,
              previewSql: long,
              tableName: long,
              invalidName: '<b>Required</b>',
            },
          }
      },
      { mode, long },
    )
    await expect(studio.locator('.studio')).toHaveAttribute('data-mode', mode)
    const buttons = studio.getByRole('button', { name: long })
    await expect(buttons).toHaveCount(3)
    const unclipped = (element: Element) =>
      element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
    for (const button of await buttons.all()) expect(await button.evaluate(unclipped)).toBe(true)
    await studio.locator('aside').getByRole('button', { name: long }).press('Enter')
    const dialog = studio.getByRole('dialog')
    await expect(dialog.getByLabel(long)).toBeFocused()
    const preview = dialog.getByRole('button', { name: long })
    expect(await preview.evaluate(unclipped)).toBe(true)
    await preview.press('Enter')
    await expect(dialog.getByRole('alert')).toHaveText('<b>Required</b>')
    await expect(dialog.locator('b')).toHaveCount(0)
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
}
