import { defineConfig } from 'vite'
export default defineConfig({
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'index.js' },
    minify: 'esbuild',
    manifest: true,
    license: { fileName: 'THIRD_PARTY_LICENSES.md' },
  },
})
