import type { Meta, StoryObj } from '@storybook/web-components-vite'
import { relatedRow } from '../src/components/related-row'
import { el } from '../src/core/ui'
import { localize } from '../src/messages'
import css from '../src/styles.css?inline'

type Args = { state: 'loaded' | 'empty' | 'error' | 'loading'; dark: boolean }

export default {
  title: 'Parker/Related Row',
  args: { state: 'loaded', dark: false },
  render({ state, dark }) {
    const host = el('div')
    const root = el('section', '', 'studio')
    root.dataset.mode = dark ? 'dark' : 'light'
    host.attachShadow({ mode: 'open' }).append(el('style', css), root)
    const controller = new AbortController()
    root.append(
      relatedRow(
        localize({}),
        {
          source: 'team_id',
          target: { schema: 'public', name: 'teams', key: 'id' },
          value: 1,
          signal: controller.signal,
          close() {
            controller.abort()
            root.replaceChildren()
          },
        },
        async () => {
          if (state === 'loading') return new Promise<never>(() => {})
          if (state === 'error') throw Error('Synthetic failure')
          return state === 'empty' ? [] : [{ id: 1, name: '<b>Design</b>', location: null }]
        },
      ),
    )
    return host
  },
} satisfies Meta<Args>

type Story = StoryObj<Args>
export const Default: Story = {}
export const Loading: Story = { args: { state: 'loading' } }
export const LoadingDark: Story = { args: { state: 'loading', dark: true } }
export const Empty: Story = { args: { state: 'empty' } }
export const ErrorState: Story = { args: { state: 'error', dark: true } }
