// Comments and opening parentheses before a statement. Nested and executable comments stay, so
// the statement behind them counts as unknown.
const lead = /^(?:\s|\(|--[^\r\n]*|#[^\r\n]*|\/\*(?!!|M!)(?:(?!\/\*|\*\/)[\s\S])*\*\/)+/
const writesRows = /^(insert|update|delete)\b/i
const reads = /^(select|show|explain|describe|desc|values|table)\b/i

/**
 * Whether running the text certainly leaves tables and columns as they are. Every semicolon
 * ends a statement here, also one in a string or comment, so doubtful text counts as a change.
 * Functions called by these statements are assumed not to change the schema.
 */
export function keepsSchema(sql: string) {
  // MySQL and MariaDB execute the content of these comments.
  if (/\/\*M?!/.test(sql)) return false
  return sql.split(';').every((part) => {
    const statement = part.replace(lead, '')
    if (!statement || writesRows.test(statement)) return true
    // SELECT INTO creates a table, and ANALYZE runs the explained statement.
    return reads.test(statement) && !/\b(into|analy[sz]e)\b/i.test(statement)
  })
}
