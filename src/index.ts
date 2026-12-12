import { version } from '../package.json'
import { type Action, bar, button, type Context, el, loading } from './core/ui'
import { localize } from './messages'
import css from './styles.css?inline'
import { transport } from './transport'
import type { Config } from './types.js'

export type * from './types.js'
export class ParkerStudio extends HTMLElement {
  readonly packageVersion = version
  private settings?: Config
  private controller?: AbortController
  private memory = new Map<string, string>()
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
      this.settings?.databaseId !== c.databaseId ||
      this.settings?.dialect !== c.dialect ||
      this.settings?.endpoint !== c.endpoint
    )
      this.memory = new Map()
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
    if (!this.settings?.keepAlive) {
      this.controller?.abort()
      this.controller = undefined
      this.shadow.replaceChildren()
    }
  }
  refresh() {
    this.restart()
  }
  reset() {
    this.memory.clear()
    this.restart()
  }
  restart() {
    this.connect(true)
  }
  private connect(invalidate: boolean) {
    if (invalidate) this.memory.delete('catalog')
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
    const run = (action: Action) => {
      error.replaceChildren()
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted()
          return action()
        })
        .catch((reason) => {
          if (signal.aborted) return
          const problem = reason instanceof Error ? reason : new Error(String(reason))
          error.replaceChildren(
            el('span', problem.message),
            button(l.dismiss, () => error.replaceChildren()),
          )
          main.querySelector('.loading')?.remove()
          config.onError?.(problem, { operation: 'studio' })
        })
    }
    const context: Context = {
      i18n,
      root,
      side,
      main,
      config,
      signal,
      run,
      send: transport(config, signal),
      state: this.memory,
      refresh: () => this.connect(false),
    }
    const kv = ['valkey', 'redis'].includes(config.dialect)
    const split = el('div', '', 'split')
    split.onpointerdown = (e) => {
      split.setPointerCapture(e.pointerId)
      split.onpointermove = (ev) => {
        side.style.width =
          Math.max(
            145,
            Math.min(root.clientWidth * 0.6, ev.clientX - root.getBoundingClientRect().left),
          ) + 'px'
      }
      split.onpointerup = () => {
        split.onpointermove = null
      }
    }
    const body = el('div', '', 'body')
    body.append(side, split, main)
    const header = bar(
      button(
        '☰',
        () => {
          side.hidden = !side.hidden
        },
        '',
        l.toggleSidebar,
      ),
      el('strong', config.dialect.toUpperCase()),
      button(l.browse, () => this.refresh(), 'active'),
    )
    if (
      config.features?.console !== false &&
      !config.features?.readOnly &&
      !config.features?.schemaReadOnly
    )
      header.append(
        button(l.console, () =>
          run(async () => {
            ;(await import('./features/console')).openConsole(context)
          }),
        ),
      )
    header.append(
      el('span', '', 'grow'),
      button(l.refresh, () => this.refresh()),
    )
    root.append(header, error, body)
    main.append(loading(i18n))
    this.shadow.replaceChildren(style, root)
    run(async () => {
      const module = kv ? await import('./features/keys') : await import('./features/tables')
      signal.throwIfAborted()
      await module.mount(context)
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
