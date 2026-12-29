// Isolated build config for the P3 graph-next Git Graph editor.
// Output stays under src/graph-next/dist so P3a does not touch package.json,
// vite.config.mjs, or the existing src/graph.* legacy editor.
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('./src/graph-next', import.meta.url)),
  base: './',
  build: {
    outDir: fileURLToPath(new URL('./src/graph-next/dist', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    assetsDir: 'assets',
    sourcemap: false,
    rolldownOptions: {
      input: fileURLToPath(new URL('./src/graph-next/index.html', import.meta.url))
    }
  }
})
