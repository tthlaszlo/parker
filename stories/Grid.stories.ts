import type { Meta, StoryObj } from '@storybook/web-components-vite'
import { grid, gridLoader } from '../src/components/grid'
import { el } from '../src/core/ui'
import { localize } from '../src/messages'
import css from '../src/styles.css?inline'

type Args = { compact: boolean; dark: boolean; count: number; loading: boolean }

export default {
  title: 'Parker/Grid',
  args: { compact: false, dark: false, count: 8, loading: false },
  argTypes: { count: { control: { type: 'range', min: 0, max: 500 } } },
  render({ compact, dark, count, loading }) {
    const host = el('div')
    const height = 360
    host.style.height = `${height}px`
    const root = el('section', '', 'studio')
    root.dataset.mode = dark ? 'dark' : 'light'
    host.attachShadow({ mode: 'open' }).append(el('style', css), root)
    if (loading) {
      root.append(gridLoader(localize({}), 'projects', compact, window.innerWidth, height))
      return host
    }
    const rows = Array.from({ length: count }, (_, i) => [
      i + 1,
      i === 0 ? '<b>Atlas</b>' : `Project ${i + 1}`,
      i % 2 ? 'Active' : null,
    ])
    const selected = new Set<number>()
    root.append(
      grid(localize({}), ['id', 'name', 'status'], rows, {
        compact,
        selected,
        select(i, on) {
          if (on) selected.add(i)
          else selected.delete(i)
        },
      }),
    )
    return host
  },
} satisfies Meta<Args>

type Story = StoryObj<Args>
export const Default: Story = {}
export const Loading: Story = { args: { loading: true } }
export const Empty: Story = { args: { count: 0 } }
export const CompactDark: Story = { args: { compact: true, dark: true, count: 500 } }
