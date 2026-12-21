import { show } from '../core/ui'

export class Drafts {
  readonly rows = new Map<number, Map<string, string | null>>()

  stage(row: number, column: string, original: unknown, value: string | null) {
    const changes = this.rows.get(row) ?? new Map<string, string | null>()
    if (value === (original === null ? null : show(original))) changes.delete(column)
    else changes.set(column, value)
    if (changes.size) this.rows.set(row, changes)
    else this.rows.delete(row)
  }
}
