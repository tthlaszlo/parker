import { version } from '../package.json'
import { Session } from './core/catalog'
import { progress, shell } from './core/shell'
import { snapshotStore } from './core/snapshot'
import { type Action, button, type Context, el, loading } from './core/ui'
import { localize } from './messages'
import css from './styles.css?inline'
import { transport } from './transport'
import type { Config, Statement } from './types.js'

export type * from './types.js'
export class ParkerStudio extends HTMLElement {
  readonly packageVersion = version
  private settings?: Config
  private controller?: AbortController
  private memory = new Session()
  private shadow = this.attachShadow({ mode: 'open' })
  set config(c: Config | undefined) {
    if (!c) {
      this.controller?.abort()
      this.memory.clear()
      this.settings = undefined
      this.shadow.replaceChildren()
      return
    }
    if (
      this.settings?.snippetStore !== c.snippetStore ||
      this.settings?.catalogStore !== c.catalogStore ||
      this.settings?.databaseId !== c.databaseId ||
      this.settings?.dialect !== c.dialect ||
      this.settings?.endpoint !== c.endpoint
    ) {
      this.memory.forget()
      this.memory = new Session()
    }
    this.settings = c
    this.restart()
  }
  get config(): Config | undefined {
    return this.settings
  }
  connectedCallback() {
    if (!this.controller) this.restart()
  }
  disconnectedCallback() {
    if (!this.settings?.keepAlive || this.shadow.querySelector('[data-dirty], .inline-editor')) {
      this.controller?.abort()
      this.controller = undefined
      this.memory.forget()
      this.shadow.replaceChildren()
    }
  }
  refresh() {
    this.memory.bypass = true
    this.restart()
  }
  reset() {
    this.memory.clear()
    this.restart()
  }
  restart() {
    this.connect(true)
  }
  private connect(invalidate: boolean, mode?: { initial?: Statement }) {
    if (invalidate) this.memory.forget()
    this.controller?.abort()
    this.controller = undefined
    const config = this.settings
    if (!config || !this.isConnected) return
    this.controller = new AbortController()
    const signal = this.controller.signal
    const style = el('style', css),
      root = el('section', '', 'studio'),
      side = el('aside'),
      main = el('main'),
      error = el('div', '', 'error')
    error.setAttribute('role', 'alert')
    const i18n = localize(config)
    const { l } = i18n
    root.lang = i18n.locale
    root.dataset.mode = config.theme?.mode ?? 'auto'
    if (config.theme?.accentColor) root.style.setProperty('--accent', config.theme.accentColor)
    if (config.theme?.borderRadius) root.style.setProperty('--radius', config.theme.borderRadius)
    for (const [k, v] of Object.entries(config.cssVariables ?? {}))
      root.style.setProperty('--' + k.replace(/^--/, ''), v)
    const fail = (reason: unknown) => {
      if (signal.aborted) return
      const problem = reason instanceof Error ? reason : new Error(String(reason))
      error.replaceChildren(
        el('span', problem.message),
        button(l.dismiss, () => error.replaceChildren()),
      )
      config.onError?.(problem, { operation: 'studio' })
    }
    this.memory.store = snapshotStore(config, this.memory, fail)
    const run = (action: Action) => {
      error.replaceChildren()
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted()
          return action()
        })
        .catch((reason) => {
          if (signal.aborted) return
          main.querySelector('.loading')?.remove()
          fail(reason)
        })
    }
    const kv = ['valkey', 'redis'].includes(config.dialect)
    const update = progress({ root, config, i18n }, kv)
    const context: Context = {
      progress: update,
      console: (initial) => this.connect(false, { initial }),
      i18n,
      root,
      side,
      main,
      config,
      signal,
      run,
      fail,
      send: transport(config, signal),
      state: this.memory,
      refresh: () => this.connect(false),
    }
    root.prepend(error)
    this.shadow.replaceChildren(style, root)
    shell(context, kv, !!mode, () => this.refresh())
    update(0)
    main.append(loading(i18n))
    run(async () => {
      try {
        if (mode) {
          ;(await import('./features/console')).openConsole(context, mode.initial)
          return
        }
        // Request the grid together with the tables view, not after it. The view reports errors.
        if (!kv) import('./components/grid').catch(() => {})
        const module = kv ? await import('./features/keys') : await import('./features/tables')
        signal.throwIfAborted()
        update(1)
        await module.mount(context)
      } finally {
        root.querySelector('.startup')?.remove()
      }
      if (!signal.aborted) config.onEvent?.('ready')
    })
  }
}
declare global {
  interface HTMLElementTagNameMap {
    'parker-studio': ParkerStudio
  }
}
if (!customElements.get('parker-studio')) customElements.define('parker-studio', ParkerStudio)
