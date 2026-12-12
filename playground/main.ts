import '../src'
import type { Dialect } from '../src'
import { sample } from './sample'

const [engine, theme] = document.querySelectorAll('select')
const studio = document.querySelector('parker-studio')
const endpoint = import.meta.env.VITE_PARKER_ENDPOINT
const adapters = new Map<string, ReturnType<typeof sample>>()
function connect() {
  const dialect = engine.value as Dialect
  if (!adapters.has(dialect)) adapters.set(dialect, sample())
  if (!studio) return
  studio.config = {
    dialect,
    databaseId: dialect,
    theme: { mode: theme.value as 'dark' | 'light' | 'auto' },
    ...(endpoint ? { endpoint } : adapters.get(dialect)),
  }
  const title = document.querySelector('header span')
  if (title && endpoint) title.textContent = 'External endpoint · ' + endpoint
}
engine.onchange = theme.onchange = connect
connect()
