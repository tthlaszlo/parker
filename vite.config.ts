import { defineConfig, type Plugin } from 'vite'

// The tables view also needs rolldown's helper chunk, which source code cannot import.
// Request it next to the grid, or it is only discovered after the view has arrived.
const preloadRuntime: Plugin = {
  name: 'parker:preload-runtime',
  apply: 'build',
  renderChunk(code, chunk, _options, { chunks }) {
    if (!chunk.facadeModuleId?.endsWith('/src/index.ts')) return
    const file = (name: string) => Object.values(chunks).find((c) => c.name === name)?.fileName
    const runtime = file('rolldown-runtime')
    if (!runtime) return
    const grid = `import("./${file('grid')}")`
    if (!code.includes(grid)) this.error('The entry no longer requests the grid')
    return { code: code.replace(grid, `Promise.all([${grid},import("./${runtime}")])`), map: null }
  },
}

export default defineConfig({
  plugins: [preloadRuntime],
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'index.js' },
    minify: 'oxc',
    manifest: true,
    license: { fileName: 'THIRD_PARTY_LICENSES.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          // One file for what the entry always needs, so lazy views wait for fewer requests.
          // Keep it out of index.js: a host may import that with a query string, and chunks
          // importing './index.js' would then run a second copy of it.
          groups: [{ name: 'core', test: /[\\/]src[\\/](core|messages[\\/]index|transport)/ }],
        },
      },
    },
  },
})
