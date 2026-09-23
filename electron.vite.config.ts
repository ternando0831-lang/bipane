import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'

const shared = { '@shared': resolve(__dirname, 'src/shared') }

export default defineConfig({
  // electron-updater stays a real module in node_modules (electron-builder packs `dependencies`); everything else
  // the main process uses (yazl / yauzl) is bundled into out/main
  main: { resolve: { alias: shared }, build: { rollupOptions: { external: ['electron-updater'] } } },
  preload: { resolve: { alias: shared } },
  renderer: {
    resolve: { alias: shared },
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } }
  }
})
