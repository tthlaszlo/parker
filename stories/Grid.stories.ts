import type { Meta, StoryObj } from '@storybook/web-components-vite'
import { grid, gridLoader } from '../src/components/grid'
import { relatedRow } from '../src/components/related-row'
import { el } from '../src/core/ui'
import { localize } from '../src/messages'
import css from '../src/styles.css?inline'

type Args = {
  compact: boolean
  dark: boolean
  count: number
  loading: boolean
  foreignKey: boolean
}

export default {
  title: 'Parker/Grid',
  args: { compact: false, dark: false, count: 8, loading: false, foreignKey: false },
  argTypes: { count: { control: { type: 'range', min: 0, max: 500 } } },
  render({ compact, dark, count, loading, foreignKey }) {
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
      ...(foreignKey ? [i === 2 ? null : (i % 2) + 1] : []),
    ])
    const selected = new Set<number>()
    root.append(
      grid(localize({}), ['id', 'name', 'status', ...(foreignKey ? ['team_id'] : [])], rows, {
        compact,
        selected,
        references: foreignKey
          ? [undefined, undefined, undefined, { schema: 'public', name: 'teams', key: 'id' }]
          : undefined,
        preview: (request) =>
          relatedRow(localize({}), request, async () => [
            { id: request.value, name: request.value === 1 ? 'Design' : 'Engineering' },
          ]),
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
export const ForeignKey: Story = {
  args: { foreignKey: true, count: 500, compact: true, dark: true },
}
