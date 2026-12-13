import type { Meta, StoryObj } from '@storybook/web-components-vite'
import { waitFor } from 'storybook/test'
import '../src'
import { sample } from '../playground/sample'

type Args = { dark: boolean; extended: boolean }

export default {
  title: 'Parker/Add Record',
  args: { dark: false, extended: false },
  render({ dark, extended }) {
    const studio = document.createElement('parker-studio')
    studio.style.height = 'calc(100vh - 2rem)'
    studio.config = {
      ...sample(extended),
      dialect: 'postgresql',
      databaseId: 'example',
      theme: { mode: dark ? 'dark' : 'light' },
    }
    return studio
  },
  async play({ canvasElement }) {
    const root = canvasElement.querySelector('parker-studio')?.shadowRoot
    const add = await waitFor(() => {
      const button = root?.querySelector<HTMLButtonElement>('button.insert:enabled')
      if (!button) throw Error('Waiting for table')
      return button
    })
    add.focus()
    add.click()
  },
} satisfies Meta<Args>

type Story = StoryObj<Args>
export const Default: Story = {}
export const Dark: Story = { args: { dark: true } }
export const AllFields: Story = { args: { extended: true } }
