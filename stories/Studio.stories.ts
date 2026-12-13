import type { Meta, StoryObj } from '@storybook/web-components-vite'
import '../src'
import { sample } from '../playground/sample'
import type { Dialect } from '../src'

type Args = {
  dialect: Dialect
  mode: 'light' | 'dark'
  readOnly: boolean
  narrow: boolean
}

export default {
  title: 'Parker/Studio',
  args: { dialect: 'postgresql', mode: 'light', readOnly: false, narrow: false },
  argTypes: {
    dialect: { control: 'select', options: ['postgresql', 'mysql', 'mariadb', 'redis', 'valkey'] },
    mode: { control: 'radio', options: ['light', 'dark'] },
  },
  render({ dialect, mode, readOnly, narrow }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    if (narrow) studio.style.maxWidth = '375px'
    studio.config = {
      ...sample(),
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
