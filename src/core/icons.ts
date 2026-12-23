import { type Action, button, el } from './ui'

const paths = {
  table: 'M3 4h18v16H3zM3 9h18M9 9v11',
  terminal: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  panel: 'M3 4h18v16H3zM9 4v16m8-11-3 3 3 3',
  expand: 'M14 4h6v6m0-6-6 6M4 14v6h6m-6 0 6-6',
  shrink: 'M20 4l-6 6V4m0 6h6M4 20l6-6v6m0-6H4',
  plus: 'M4 12h16M12 4v16',
  refresh: 'M21 10a9 9 0 0 0-16-4L3 9m0-6v6h6m-6 5a9 9 0 0 0 16 4l2-3m0 6v-6h-6',
  filter: 'M2 5h20M6 12h12m-9 7h6',
  columns: 'M3 3h18v18H3zM9 3v18m6-18v18',
  sort: 'M7 3v18m-4-4 4 4 4-4m6 4V3m-4 4 4-4 4 4',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  upload: 'M12 15V3m-5 5 5-5 5 5M3 15v5h18v-5',
  left: 'M20 12H4m7-7-7 7 7 7',
  right: 'M4 12h16m-7-7 7 7-7 7',
  previous: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  history: 'M3 10a9 9 0 1 1 1 7M3 4v6h6m3-3v6l4 2',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0zm-2 6 6 6',
  settings:
    'M3 7h5m5 0h8M3 17h10m5 0h3M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z',
  tools: 'M21 6a6 6 0 0 1-7 8L6 22l-4-4 8-8a6 6 0 0 1 8-7l-4 4 3 3z',
  keys: 'M2 5h20v14H2zM6 9h.1m4 0h.1m4 0h.1m4 0h.1M7 15h10',
  link: 'M10 7H7a5 5 0 0 0 0 10h3m4 0h3a5 5 0 0 0 0-10h-3M8 12h8',
  key: 'M21 8a6 6 0 0 1-8 6l-3 3H7v3H3v-4l7-7a6 6 0 1 1 11-1zM16 7h.1',
  run: 'M6 3l14 9-14 9z',
  save: 'M4 3h13l4 4v14H3V3zM8 3v6h8V3M7 21v-8h10v8',
  edit: 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15',
}
export function icon(name: keyof typeof paths) {
  return pathIcon(paths[name])
}
export function pathIcon(data: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', data)
  svg.append(path)
  return svg
}
export function decorate(b: HTMLButtonElement, name: keyof typeof paths, show = false) {
  const text = b.textContent ?? ''
  b.title = text
  b.classList.add(show ? 'with-icon' : 'icon')
  b.replaceChildren(icon(name), el('span', text, show ? '' : 'sr'))
  return b
}
export function tool(name: keyof typeof paths, title: string, action: Action, show = false) {
  return decorate(button(title, action), name, show)
}
