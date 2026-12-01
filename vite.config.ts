import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import tailwind from '@tailwindcss/vite'

export default defineConfig({
  plugins: [tailwind()],
  resolve: { alias: [
    { find: /^\.\/geist\//, replacement: fileURLToPath(new URL('./app/assets/fonts/geist/', import.meta.url)) },
    { find: /^\.\/geist_mono\//, replacement: fileURLToPath(new URL('./app/assets/fonts/geist_mono/', import.meta.url)) },
  ] },
  publicDir: 'public',
  build: {
    outDir: 'dist/assets',
    rollupOptions: {
      input: 'app/javascript/application.ts',
      output: {
        entryFileNames: 'ifinance.js',
        assetFileNames: (asset) => asset.names.some((name) => name.endsWith('.css'))
          ? 'ifinance.css'
          : '[name]-[hash][extname]',
      },
    },
  },
})
