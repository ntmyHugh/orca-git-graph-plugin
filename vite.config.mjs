import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('./src/editor', import.meta.url)),
  base: './',
  build: {
    outDir: fileURLToPath(new URL('./ui', import.meta.url)),
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        editor: fileURLToPath(new URL('./src/editor/editor.html', import.meta.url))
      }
    }
  }
})
