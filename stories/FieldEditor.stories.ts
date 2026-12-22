import type { Meta, StoryObj } from '@storybook/web-components-vite'
import css from '../src/components/add-record.css?inline'
import { fieldEditor } from '../src/components/field-editor'
import editorCss from '../src/components/field-editor.css?inline'
import { button, el } from '../src/core/ui'
import { fieldFromColumn } from '../src/dialects/fields'
import { labels } from '../src/messages'
import { sqlLabels } from '../src/messages/sql'
import styles from '../src/styles.css?inline'

const fields = {
  status: ['enum', 'Draft', ['Draft', 'In review', 'Active', 'Closed']],
  team_id: ['integer', ''],
  active: ['boolean', true],
  due_date: ['date', '2026-12-15'],
  starts_at: ['timestamp', '2026-12-15T10:30'],
  quantity: ['integer', '42'],
  amount: ['decimal', '9007199254740993.0123'],
  settings: ['jsonb', { theme: 'dark', limit: 50 }],
  description: ['text', 'Project notes'],
  external_id: ['uuid', ''],
  tags: ['array', ['design', 'review']],
} as const
type Args = { field: keyof typeof fields; dark: boolean }
const teams = Array.from({ length: 45 }, (_, i) => [
  String(i + 1),
  ['Design', 'Engineering', 'Research'][i] ?? `Team ${i + 1}`,
])
export default {
  title: 'Parker/Field Editor',
  args: { field: 'status', dark: false },
  argTypes: { field: { control: 'select', options: Object.keys(fields) } },
  render({ field, dark }) {
    const [type, value, options] = fields[field] as readonly [string, unknown, unknown?]
    const metadata = fieldFromColumn([
      field,
      type,
      'YES',
      null,
      0,
      null,
      0,
      options,
      field === 'team_id' ? ['public', 'teams', 'id'] : null,
    ])
    const host = el('div')
    const root = el('section', '', 'studio')
    root.dataset.mode = dark ? 'dark' : 'light'
    const form = el('div', '', 'add-record')
    form.style.cssText = 'max-width:560px;width:100%;margin:24px auto;padding:16px'
    const l = labels({}, sqlLabels)
    const controller = new AbortController()
    const editor = fieldEditor(
      metadata,
      value,
      l,
      {
        dialect: 'postgresql',
        queryFn: async (sql, params) => {
          if (sql.includes('AS caption')) return [['name']]
          const offset = Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0)
          return teams
            .filter((row) =>
              row
                .join(' ')
                .toLowerCase()
                .includes(String(Object.values(params)[0] ?? '').toLowerCase()),
            )
            .slice(offset, offset + 21)
        },
      },
      controller.signal,
      () => {
        result.textContent = ''
      },
    )
    const result = el('output', '', 'mono')
    const label = el('label', field, 'mono')
    label.htmlFor = editor.control.id = 'example-field'
    form.append(
      label,
      el('small', type),
      editor.root,
      button('Validate', () => {
        try {
          editor.read()
          result.textContent = 'Valid'
        } catch {
          result.textContent = 'Invalid value'
        }
      }),
      result,
    )
    form.style.display = 'grid'
    form.style.gap = '10px'
    root.append(form)
    host.attachShadow({ mode: 'open' }).append(el('style', styles + css + editorCss), root)
    return host
  },
} satisfies Meta<Args>

type Story = StoryObj<Args>
export const Enum: Story = {}
export const ForeignKey: Story = { args: { field: 'team_id' } }
export const BooleanSwitch: Story = { args: { field: 'active' } }
export const DatePicker: Story = { args: { field: 'due_date' } }
export const Timestamp: Story = { args: { field: 'starts_at' } }
export const Integer: Story = { args: { field: 'quantity' } }
export const Decimal: Story = { args: { field: 'amount' } }
export const Json: Story = { args: { field: 'settings' } }
export const Text: Story = { args: { field: 'description' } }
export const Uuid: Story = { args: { field: 'external_id' } }
export const ArrayValues: Story = { args: { field: 'tags' } }
