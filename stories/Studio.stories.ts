import type { Meta, StoryObj } from '@storybook/web-components-vite'
import { waitFor } from 'storybook/test'
import '../src'
import { sample } from '../playground/sample'
import type { Dialect } from '../src'

type Args = {
  dialect: Dialect
  mode: 'light' | 'dark'
  readOnly: boolean
  narrow: boolean
  extended: boolean
}

export default {
  title: 'Parker/Studio',
  args: { dialect: 'postgresql', mode: 'light', readOnly: false, narrow: false, extended: false },
  argTypes: {
    dialect: { control: 'select', options: ['postgresql', 'mysql', 'mariadb', 'redis', 'valkey'] },
    mode: { control: 'radio', options: ['light', 'dark'] },
  },
  render({ dialect, mode, readOnly, narrow, extended }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    if (narrow) studio.style.maxWidth = '375px'
    studio.config = {
      ...sample(extended),
      databaseId: dialect,
      dialect,
      theme: { mode },
      features: { readOnly },
    }
    return studio
  },
} satisfies Meta<Args>

type Story = StoryObj<Args>
export const Paging: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const range = await waitFor(() => {
      const button = root?.querySelector<HTMLButtonElement>('.pagination button')
      if (!button) throw Error('Waiting for page range')
      return button
    })
    range.click()
  },
}
export const Tables: Story = {}

function countState(count?: () => Promise<never>): Story {
  return {
    render({ mode, narrow }) {
      const studio = document.createElement('parker-studio')
      studio.style.height = 'calc(100vh - 2rem)'
      if (narrow) studio.style.maxWidth = '375px'
      const host = sample()
      studio.config = {
        dialect: 'postgresql',
        theme: { mode },
        ...host,
        queryFn: (sql, params) =>
          count && sql.startsWith('SELECT COUNT(*)') ? count() : host.queryFn(sql, params),
      }
      return studio
    },
    async play({ canvasElement }) {
      const root = canvasElement.querySelector('parker-studio')?.shadowRoot
      await waitFor(() => {
        if (!root?.querySelector('.pagination')) throw Error('Waiting for data')
      })
      root?.querySelector<HTMLButtonElement>('[title="Settings"]')?.click()
      root?.querySelector<HTMLInputElement>('[aria-label^="Show total"]')?.click()
      root?.querySelector<HTMLElement>('.menu')?.hidePopover()
    },
  }
}
export const CountTotal = countState()
export const CountTotalNarrow: Story = { ...countState(), args: { narrow: true, mode: 'dark' } }
export const CountPending = countState(() => new Promise(() => {}))
export const CountFailed = countState(async () => {
  throw Error('Count timed out')
})
export const ReadOnly: Story = { args: { readOnly: true, dialect: 'mysql' } }
export const NarrowDark: Story = { args: { narrow: true, mode: 'dark' } }
export const Keys: Story = { args: { dialect: 'redis' } }

export const ExpiredKey: Story = {
  args: { dialect: 'redis', mode: 'dark' },
  render({ dialect, mode }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    const host = sample()
    studio.config = {
      dialect,
      databaseId: dialect,
      theme: { mode },
      // The key expires while the editor is open.
      commandFn: async (args) => (args[0] === 'SET' ? null : host.commandFn(args)),
    }
    return studio
  },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const find = (scope: string, text: string) =>
      waitFor(() => {
        const button = Array.from(root?.querySelectorAll<HTMLButtonElement>(scope) ?? []).find(
          (b) => b.textContent === text,
        )
        if (!button) throw Error(`Waiting for ${text}`)
        return button
      })
    ;(await find('main button', 'Edit')).click()
    const box = root?.querySelector<HTMLTextAreaElement>('dialog textarea')
    if (box) box.value = 'Typed before the key expired'
    ;(await find('dialog button', 'Save')).click()
  },
}

// One hash, whose script refuses a change: the field was changed elsewhere, or one to add exists.
function hashStudio(mode: Args['mode'], readOnly: boolean, refusal = 'changed') {
  const studio = document.createElement('parker-studio')
  studio.style.height = 'calc(100vh - 2rem)'
  studio.config = {
    dialect: 'redis',
    databaseId: 'redis',
    theme: { mode },
    features: { readOnly },
    commandFn: async ([command]) => {
      if (command === 'SCAN') return ['0', ['user:1']]
      if (command === 'TYPE') return 'hash'
      if (command === 'TTL') return 600
      if (command === 'EVAL') return refusal
      return ['0', ['name', 'Forest', 'bio', `<b>Plain text</b> ${'long '.repeat(200)}`]]
    },
  }
  return studio
}
export const ChangedEntry: Story = {
  args: { dialect: 'redis', mode: 'dark' },
  render: ({ mode }) => hashStudio(mode, false),
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const find = <T extends HTMLElement>(selector: string) =>
      waitFor(() => {
        const found = root?.querySelector<T>(selector)
        if (!found) throw Error(`Waiting for ${selector}`)
        return found
      })
    ;(await find('main [data-at="0:1"]')).dispatchEvent(new MouseEvent('dblclick'))
    ;(await find<HTMLTextAreaElement>('dialog textarea[aria-label="Value"]')).value = 'Meadow'
    ;(await find('dialog .primary')).click()
  },
}
export const TakenField: Story = {
  args: { dialect: 'redis', mode: 'dark' },
  render: ({ mode }) => hashStudio(mode, false, 'exists'),
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const find = (selector: string, text = '') =>
      waitFor(() => {
        const found = Array.from(root?.querySelectorAll<HTMLElement>(selector) ?? []).find(
          (node) => !text || node.textContent === text,
        )
        if (!found) throw Error(`Waiting for ${selector}`)
        return found
      })
    ;(await find('main button', 'Add entry')).click()
    for (const [label, text] of [
      ['Field', 'name'],
      ['Value', 'Meadow'],
    ])
      ((await find(`dialog input[aria-label="${label}"]`)) as HTMLInputElement).value = text
    ;(await find('dialog .primary')).click()
  },
}
export const ReadOnlyEntries: Story = {
  args: { dialect: 'redis', readOnly: true },
  render: ({ mode }) => hashStudio(mode, true),
}

export const Structure: Story = {
  args: { extended: true, readOnly: true },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const structure = await waitFor(() => {
      const tab = root?.querySelector<HTMLButtonElement>(
        '.toolbar .segments button:nth-child(2):enabled',
      )
      if (tab?.textContent !== 'Structure') throw Error('Waiting for table')
      return tab
    })
    structure.click()
  },
}

export const MysqlStructure: Story = { ...Structure, args: { ...Structure.args, dialect: 'mysql' } }
export const MariadbStructure: Story = {
  ...Structure,
  args: { ...Structure.args, dialect: 'mariadb', mode: 'dark', narrow: true },
}

export const StructureLoading: Story = {
  args: Structure.args,
  render({ dialect, mode, narrow }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    if (narrow) studio.style.maxWidth = '375px'
    const host = sample(true)
    studio.config = {
      dialect,
      databaseId: 'structure-loading',
      theme: { mode },
      features: { readOnly: true },
      // Grid reads answer, while the Structure sections keep waiting.
      queryFn: async (sql, params) =>
        !sql.includes('AS reference_info') &&
        /pg_class|pg_policies|AS generation|AS source_table|AS iname|^SHOW CREATE/.test(sql)
          ? new Promise(() => {})
          : host.queryFn(sql, params),
    }
    return studio
  },
  play: Structure.play,
}
export const StructureLoadingDark: Story = {
  ...StructureLoading,
  args: { ...Structure.args, dialect: 'mariadb', mode: 'dark', narrow: true },
}

export const LargeCatalogStructure: Story = {
  args: { ...Structure.args, dialect: 'mariadb', narrow: true },
  render({ dialect, mode, readOnly }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    studio.style.maxWidth = '375px'
    const host = sample(true)
    studio.config = {
      ...host,
      dialect,
      databaseId: 'large-catalog',
      theme: { mode },
      features: { readOnly },
      queryFn: async (sql, params) => {
        if (!sql.includes('information_schema.tables')) return host.queryFn(sql, params)
        const tables = ['projects', 'teams'].map((entity) => ({
          ns: 'public',
          entity,
          kind: 'BASE TABLE',
        }))
        const extra = Array.from({ length: 1001 }, (_, i) => ({
          ns: 'public',
          entity: `site_${i}`,
          kind: 'BASE TABLE',
        }))
        const [, size, offset] = /LIMIT (\d+) OFFSET (\d+)/.exec(sql) ?? []
        return [...tables, ...extra].slice(Number(offset), Number(offset) + Number(size))
      },
    }
    return studio
  },
  play: Structure.play,
}

export const ListingTables: Story = {
  args: { narrow: true },
  render({ dialect, mode, narrow }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    if (narrow) studio.style.maxWidth = '375px'
    const host = sample()
    studio.config = {
      dialect,
      databaseId: 'listing',
      theme: { mode },
      batchSizes: { tables: 2 },
      // The first page answers, the rest of the catalog keeps loading.
      queryFn: async (sql, params) => {
        if (!sql.includes('information_schema.tables') || sql.includes('AS owner_name'))
          return host.queryFn(sql, params)
        if (!sql.endsWith('OFFSET 0')) return new Promise(() => {})
        return ['projects', 'teams'].map((entity) => ({
          ns: 'public',
          entity,
          kind: 'BASE TABLE',
        }))
      },
    }
    return studio
  },
}
export const ListingFailed: Story = {
  ...ListingTables,
  args: { narrow: true, mode: 'dark' },
  render(args, context) {
    const studio = ListingTables.render?.(args, context) as HTMLElementTagNameMap['parker-studio']
    const config = studio.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    studio.config = {
      ...config,
      queryFn: async (sql, params, options) => {
        if (sql.includes('information_schema.tables') && sql.endsWith('OFFSET 2'))
          throw Error('Request failed')
        return query(sql, params, options)
      },
    }
    return studio
  },
}

export const StoredCatalog: Story = {
  ...ListingTables,
  render(args, context) {
    const studio = ListingTables.render?.(args, context) as HTMLElementTagNameMap['parker-studio']
    const config = studio.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    studio.config = {
      ...config,
      databaseId: 'stored',
      catalogStore: {
        load: () => ({
          version: 1,
          tables: ['archive', 'projects', 'teams'].map((name) => ['public', name, 'BASE TABLE']),
          last: ['public', 'projects', 'BASE TABLE'],
          columns: [
            {
              schema: 'public',
              name: 'projects',
              rows: [
                ['id', 'integer', 'NO', null, 1],
                ['name', 'text', 'NO', null, 0],
              ],
            },
          ],
        }),
        save() {},
      },
      // Nothing confirms the stored list and columns.
      queryFn: async (sql, params, options) =>
        sql.includes('information_schema.') ? new Promise(() => {}) : query(sql, params, options),
    }
    return studio
  },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    await waitFor(() => {
      if (!root?.querySelector('[role=gridcell]')) throw Error('Waiting for rows')
    })
    root?.querySelector<HTMLButtonElement>('.insert')?.click()
  },
}

export const ForeignKey: Story = {
  args: { extended: true, readOnly: true },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const trigger = await waitFor(() => {
      const grid = root?.querySelector<HTMLElement>('.viewport')
      if (!grid) throw Error('Waiting for grid')
      const button = grid.querySelector<HTMLButtonElement>('.resolve')
      if (button) return button
      grid.scrollLeft += grid.clientWidth
      throw Error('Waiting for foreign key')
    })
    trigger.scrollIntoView({ inline: 'center', block: 'nearest' })
    trigger.click()
  },
}

export const Filters: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const trigger = await waitFor(() => {
      const button = root?.querySelector<HTMLButtonElement>('.toolbar button[title="Filter"]')
      if (!button) throw Error('Waiting for filters')
      return button
    })
    trigger.click()
  },
}

export const FiltersDark: Story = { ...Filters, args: { mode: 'dark', narrow: true } }

export const OrFilters: Story = {
  async play(context) {
    await Filters.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    root?.querySelector<HTMLButtonElement>('button[title="Add filter"]')?.click()
    const join = root?.querySelector<HTMLSelectElement>('.filter-join select')
    if (join) join.value = 'OR'
    root?.querySelectorAll<HTMLInputElement>('.filters input').forEach((input, i) => {
      input.value = String(i + 1)
    })
    root?.querySelector<HTMLButtonElement>('.filters .primary')?.click()
  },
}

export const ColumnPicker: Story = {
  async play(context) {
    await Filters.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    root?.querySelector<HTMLButtonElement>('.filter-column')?.click()
    await waitFor(() => {
      if (!root?.querySelector('.column-picker:popover-open')) throw Error('Waiting for columns')
    })
  },
}

export const EnumFilter: Story = {
  async play(context) {
    await ColumnPicker.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    const options = root?.querySelectorAll<HTMLElement>('.column-picker [role="option"]')
    Array.from(options ?? [])
      .find((option) => option.firstElementChild?.textContent === 'status')
      ?.click()
  },
}

export const WrappedFilters: Story = {
  async play(context) {
    await EnumFilter.play?.(context)
    const studio = context.canvasElement.querySelector('parker-studio')
    if (!studio?.shadowRoot) throw Error('Missing studio')
    studio.style.maxWidth = '750px'
    const root = studio.shadowRoot
    const operator = root.querySelector<HTMLSelectElement>('.operator')
    if (!operator) throw Error('Missing operator')
    operator.value = 'IN'
    operator.dispatchEvent(new Event('change'))
    root.querySelector<HTMLButtonElement>('button[title="Add filter"]')?.click()
  },
}

async function openCell(canvasElement: HTMLElement, column: number) {
  const root = canvasElement.querySelector('parker-studio')?.shadowRoot
  const cell = await waitFor(() => {
    // Count within the first row, since a narrow first paint omits later columns.
    const row = root?.querySelector('[role=row]:not(.header)')
    const target = row?.querySelectorAll('[role=gridcell]')[column]
    if (!target) throw Error('Waiting for cell')
    return target
  })
  cell.dispatchEvent(new MouseEvent('dblclick'))
}

export const CellTools: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const cell = await waitFor(() => {
      const target = root?.querySelectorAll<HTMLElement>('[role=gridcell]')[1]
      if (!target) throw Error('Waiting for cell')
      return target
    })
    cell.focus()
  },
}
export const CellToolsDark: Story = { ...CellTools, args: { mode: 'dark' } }

export const InlineDraft: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    await openCell(canvasElement, 1)
    const editor = await waitFor(() => {
      const area = root?.querySelector('dialog textarea')
      if (!(area instanceof HTMLTextAreaElement)) throw Error('Waiting for inline editor')
      return area
    })
    editor.value = 'Pending title'
    editor.dispatchEvent(new Event('input'))
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  },
}

export const InlineEnum: Story = {
  play: ({ canvasElement }) => openCell(canvasElement, 2),
}
export const InlineDate: Story = {
  args: { mode: 'dark' },
  play: ({ canvasElement }) => openCell(canvasElement, 5),
}

export const MultipleResults: Story = {
  async play({ canvasElement }) {
    const studio = canvasElement.querySelector('parker-studio')!
    const root = studio.shadowRoot!
    const click = async (label: string) =>
      (
        await waitFor(() => {
          const button = [...root.querySelectorAll('button')].find(
            (item) => item.textContent === label,
          )
          if (!button) throw Error('Waiting for ' + label)
          return button
        })
      ).click()
    await click('SQL console')
    const editor = await waitFor(() => {
      const field = root.querySelector('textarea')
      if (!field) throw Error('Waiting for editor')
      return field
    })
    editor.value = 'SELECT 1; SELECT missing; SELECT 2'
    editor.dispatchEvent(new Event('change'))
    studio.config!.queryFn = async () => ({
      statementResults: [
        { sql: 'SELECT 1', result: [{ value: 1 }], durationMs: 2 },
        { sql: 'SELECT missing', error: { message: 'Unknown column: missing' }, durationMs: 1 },
        { result: [{ value: 2 }], durationMs: 4 },
      ],
    })
    await click('Run all')
    await waitFor(() => {
      const row = root.querySelector<HTMLInputElement>('[aria-label="Select row 1"]')
      if (!row) throw Error('Waiting for result')
      row.click()
    })
  },
}

export const IndexEditor: Story = {
  args: { extended: true },
  async play(context) {
    await Structure.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    const open = await waitFor(() => {
      const button = Array.from(root?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent === 'Alter table' && !b.disabled,
      )
      if (!button) throw Error('Waiting for structure')
      return button
    })
    open.click()
    await waitFor(() => {
      const mode = root?.querySelector<HTMLSelectElement>('dialog select[aria-label="Change"]')
      if (!mode) throw Error('Waiting for editor')
      mode.value = 'Create index'
      mode.dispatchEvent(new Event('change'))
    })
  },
}

export const CellClipboard: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const cell = await waitFor(() => {
      // Found by text, because the grid draws fewer columns until it has been measured.
      const target = Array.from(root?.querySelectorAll('[role=gridcell]') ?? []).find(
        (node) => node.textContent === 'Field Notes 1',
      )
      if (!target) throw Error('Waiting for cell')
      return target
    })
    cell.dispatchEvent(new MouseEvent('contextmenu'))
  },
}

export const ConstraintEditor: Story = {
  args: { extended: true },
  async play(context) {
    await IndexEditor.play?.(context)
    const mode = context.canvasElement
      .querySelector('parker-studio')
      ?.shadowRoot?.querySelector<HTMLSelectElement>('dialog select[aria-label="Change"]')
    if (!mode) throw Error('Missing editor')
    mode.value = 'Add constraint'
    mode.dispatchEvent(new Event('change'))
  },
}

function columnEditor(change: 'Change column' | 'Drop column', column: string): Story {
  return {
    args: { extended: true },
    async play(context) {
      await IndexEditor.play?.(context)
      const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
      const choose = (label: string, value: string) => {
        const list = root?.querySelector<HTMLSelectElement>(
          `dialog div:not([hidden]) select[aria-label="${label}"]`,
        )
        if (!list) throw Error('Missing editor')
        list.value = value
        list.dispatchEvent(new Event('change'))
      }
      choose('Change', change)
      choose('Column name', column)
      // The column is read after it is chosen.
      const loaded = change === 'Change column' ? 'input[aria-label="Nullable"]' : 'p.mono'
      await waitFor(() => {
        if (!root?.querySelector(`dialog ${loaded}`)) throw Error('Waiting for column')
      })
    },
  }
}
export const ChangeColumn = columnEditor('Change column', 'name')
export const DropColumn = columnEditor('Drop column', 'owner')

export const DropConstraint: Story = {
  args: { extended: true },
  async play(context) {
    await IndexEditor.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    const choose = (label: string, index: number) => {
      const list = root?.querySelector<HTMLSelectElement>(`dialog select[aria-label="${label}"]`)
      if (!list) throw Error('Missing editor')
      list.selectedIndex = index
      list.dispatchEvent(new Event('change'))
    }
    // The order of the Change list: Drop constraint follows Add constraint.
    choose('Change', 7)
    await waitFor(() => {
      if (!root?.querySelector('dialog select[aria-label="Constraint to drop"] option'))
        throw Error('Waiting for constraints')
    })
    choose('Constraint to drop', 1)
  },
}

export const Snippets: Story = {
  async play({ canvasElement }) {
    const studio = canvasElement.querySelector('parker-studio')
    if (!studio?.config) throw Error()
    studio.config = {
      ...studio.config,
      snippetStore: {
        load: () => ({
          folders: ['Reports', 'Empty'],
          snippets: [{ name: 'Reports/sample.sql', text: 'SELECT 42' }],
          active: 'Reports/sample.sql',
        }),
        save: () => {},
      },
    }
    await waitFor(() => {
      const tab = studio.shadowRoot?.querySelector<HTMLButtonElement>(
        'button[title="SQL console"]:enabled',
      )
      if (!tab) throw Error()
      tab.click()
    })
  },
}

export const GeneratedColumn: Story = {
  args: { extended: true },
  async play(context) {
    await IndexEditor.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    const mode = root?.querySelector<HTMLSelectElement>('dialog select[aria-label="Change"]')
    if (!mode) throw Error('Missing editor')
    mode.value = 'Add columns'
    mode.dispatchEvent(new Event('change'))
    for (const [label, value] of [
      ['Table name', 'portfolio'],
      ['Column name', 'doubled'],
      ['Generated expression', 'id * 2'],
    ]) {
      const field = root?.querySelector<HTMLInputElement>(`dialog input[aria-label="${label}"]`)
      if (!field) throw Error('Missing field')
      field.value = value
    }
  },
}

export const FilteredView: Story = {
  args: { extended: true },
  async play(context) {
    await Structure.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    const find = (text: string) =>
      waitFor(() => {
        const b = Array.from(root?.querySelectorAll('button') ?? []).find(
          (b) => b.textContent === text && !b.disabled,
        )
        if (!b) throw Error('Waiting for ' + text)
        return b
      })
    const create = await find('Create view')
    create.click()
    const add = await find('Add condition')
    add.click()
    for (const [label, value] of [
      ['View name', 'selected_projects'],
      ['Comparison value', '1'],
    ]) {
      const field = root?.querySelector<HTMLInputElement>(`dialog input[aria-label="${label}"]`)
      if (!field) throw Error('Missing input')
      field.value = value
    }
  },
}

export const ViewDefinition: Story = {
  render() {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    const fixture = sample(true)
    studio.config = {
      dialect: 'postgresql',
      databaseId: 'filtered',
      queryFn: async (sql, params) => {
        if (sql.includes('information_schema.tables'))
          return [{ ns: 'public', entity: 'projects', kind: 'VIEW' }]
        if (sql.includes('pg_get_viewdef'))
          return [{ definition: 'SELECT id, name FROM public.items WHERE id = 1;', mode: 'OWNER' }]
        return fixture.queryFn(sql, params)
      },
    }
    return studio
  },
  async play(context) {
    await Structure.play?.(context)
    const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
    const open = await waitFor(() => {
      const b = Array.from(root?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent === 'Alter view' && !b.disabled,
      )
      if (!b) throw Error('Waiting for view')
      return b
    })
    open.click()
  },
}

function tableReview(name: string): Story {
  return {
    args: { extended: true },
    async play(context) {
      await Structure.play?.(context)
      const root = context.canvasElement.querySelector('parker-studio')?.shadowRoot
      const open = await waitFor(() => {
        const action = Array.from(root?.querySelectorAll('button') ?? []).find(
          (b) => b.textContent === name,
        )
        if (!action) throw Error('Waiting for table actions')
        return action
      })
      open.click()
    },
  }
}
export const DropTable = tableReview('Drop table')
export const TruncateTable = tableReview('Truncate table')

function footMenu(name: 'Settings' | 'Tools'): Story {
  return {
    async play({ canvasElement }) {
      const root = canvasElement.querySelector('parker-studio')?.shadowRoot
      await waitFor(() => {
        if (!root?.querySelector('.pagination')) throw Error('Waiting for data')
      })
      root?.querySelector<HTMLButtonElement>(`.rail-foot [title="${name}"]`)?.click()
    },
  }
}
export const SettingsMenu = footMenu('Settings')
export const SettingsMenuDark: Story = { ...SettingsMenu, args: { mode: 'dark', narrow: true } }
export const ToolsMenu = footMenu('Tools')
export const ToolsMenuDark: Story = { ...ToolsMenu, args: { mode: 'dark', narrow: true } }

export const SelectedRows: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    for (const row of [1, 2]) {
      const check = await waitFor(() => {
        const box = root?.querySelector<HTMLInputElement>(`[aria-label="Select row ${row}"]`)
        if (!box) throw Error('Waiting for rows')
        return box
      })
      check.click()
    }
    root?.querySelector<HTMLButtonElement>('[title="Download rows"]')?.click()
  },
}
export const SelectedRowsNarrow: Story = {
  ...SelectedRows,
  args: { mode: 'dark', narrow: true },
}

export const SchemaSql: Story = {
  args: { extended: true },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    for (const name of ['Tools', 'Database schema SQL']) {
      const control = await waitFor(() => {
        if (!root?.querySelector('.pagination')) throw Error('Waiting for data')
        const button = Array.from(root.querySelectorAll('button')).find(
          (b) => b.textContent === name,
        )
        if (!button) throw Error('Waiting for schema tools')
        return button
      })
      control.click()
    }
  },
}

export const DropSelected: Story = {
  args: { extended: true },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const boxes = await waitFor(() => {
      const inputs = root?.querySelectorAll<HTMLInputElement>('.list input[type=checkbox]')
      if (!inputs || inputs.length < 2) throw Error('Waiting for tables')
      return inputs
    })
    boxes[0].click()
    boxes[1].click()
    const drop = await waitFor(() => {
      const action = Array.from(root?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent === 'Drop',
      )
      if (!action) throw Error('Waiting for selection')
      return action
    })
    drop.click()
  },
}

export const CreateFromCsv: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const action = await waitFor(() => {
      const b = root?.querySelector<HTMLButtonElement>('button[title="Create table"]:enabled')
      if (!b) throw Error('Waiting for CSV creation')
      return b
    })
    action.click()
    const csv = await waitFor(() => {
      const button = Array.from(root?.querySelectorAll('dialog button') ?? []).find(
        (b) => b.textContent === 'Create from CSV',
      )
      if (!(button instanceof HTMLButtonElement)) throw Error('Waiting for CSV option')
      return button
    })
    csv.click()
    const file = await waitFor(() => {
      const control = root?.querySelector<HTMLInputElement>('dialog input[type=file]')
      if (!control) throw Error('Waiting for file input')
      return control
    })
    const transfer = new DataTransfer()
    transfer.items.add(new File(['label,quantity\nAtlas,2,"north, west"\nOrbit,3'], 'stock.csv'))
    file.files = transfer.files
    file.dispatchEvent(new Event('change'))
  },
}

export const DiskUsage: Story = {
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    if (!root) throw Error('Missing studio')
    await waitFor(() => {
      if (!root.querySelector('[data-table]')) throw Error('Loading')
    })
    root.querySelector<HTMLButtonElement>('[title="Settings"]')?.click()
    root.querySelector<HTMLInputElement>('[aria-label^="Table disk"]')?.click()
    root?.querySelector<HTMLElement>('.menu')?.hidePopover()
  },
}

export const LongTableNames: Story = {
  render({ mode, narrow }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    if (narrow) studio.style.maxWidth = '375px'
    const fixture = sample()
    studio.config = {
      dialect: 'postgresql',
      databaseId: 'long-names',
      theme: { mode },
      queryFn: async (sql, params) => {
        if (!sql.includes('information_schema.tables')) return fixture.queryFn(sql, params)
        const size = sql.includes('AS disk_bytes') ? { disk_bytes: '32768' } : {}
        return [
          { ns: 'public', entity: 'projects', kind: 'BASE TABLE', ...size },
          {
            ns: 'public',
            entity: 'quarterly_portfolio_allocation_snapshots_archive',
            kind: 'BASE TABLE',
            ...size,
          },
          { ns: 'public', entity: 'active_projects_with_their_owning_teams_view', kind: 'VIEW' },
        ]
      },
      transactionFn: fixture.transactionFn,
    }
    return studio
  },
  play: DiskUsage.play,
}

export const LongTableNamesNarrow: Story = { ...LongTableNames, args: { narrow: true } }
