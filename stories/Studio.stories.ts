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
