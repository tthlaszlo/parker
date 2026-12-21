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
export const Tables: Story = {}
export const ReadOnly: Story = { args: { readOnly: true, dialect: 'mysql' } }
export const NarrowDark: Story = { args: { narrow: true, mode: 'dark' } }
export const Keys: Story = { args: { dialect: 'redis' } }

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
