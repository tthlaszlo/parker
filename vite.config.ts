import { defineConfig } from 'vite'
export default defineConfig({
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'index.js' },
    minify: 'oxc',
    manifest: true,
    license: { fileName: 'THIRD_PARTY_LICENSES.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          // One file for the shared modules, so lazy views wait for fewer requests.
          // Keep it out of index.js: a host may import that with a query string, and chunks
          // importing './index.js' would then run a second copy of it.
          // The SQL modules are here because other lazy chunks share them. Left in the tables
          // chunk, they make rolldown wrap it with a helper from one more file.
          groups: [
            {
              name: 'core',
              test: /[\\/]src[\\/]((core|transport)[\\/][^\\/]+|messages[\\/](index|sql)|dialects[\\/](fields|sql))\.ts$/,
            },
          ],
        },
      },
    },
  },
})
