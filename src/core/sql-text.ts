// Complete comments and opening parentheses before a statement. Nested comments and those cut by
// a semicolon stay, so the statement behind them counts as unknown.
const lead = /^(?:\s|\(|(?:--|#)[^\r\n]*\r?\n|\/\*(?:(?!\/\*|\*\/)[\s\S])*\*\/)+/
const safe = /^(select|show|explain|describe|desc|values|table|insert|update|delete)\b/i
// SELECT INTO creates a table, ANALYZE runs the explained statement, and MySQL and MariaDB
// execute the content of the comments. PostgreSQL before 15 accepts 1INTO.
const changes = /(into|analy[sz]e)\b|\/\*M?!/i

/**
 * Whether running the text certainly leaves tables and columns as they are. Every semicolon
 * ends a statement here, also one in a string or comment, so doubtful text counts as a change.
 * Functions called by these statements are assumed not to change the schema.
 */
export function keepsSchema(sql: string) {
  if (changes.test(sql.replace(/(^|;)\s*insert[ \t]+into\b/gi, ''))) return false
  return `${sql}\n`.split(';').every((part) => {
    const statement = part.replace(lead, '')
    return !statement || safe.test(statement)
  })
}
