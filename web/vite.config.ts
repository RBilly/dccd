import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Build output is embedded into the Go binary (cmd/dccd/ui).
// `npm run dev` proxies the API to a dccd running on :8080.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  base: './', // relative asset URLs: the server's <base> tag decides the path (DCCD_BASE_PATH)
  build: { outDir: '../cmd/dccd/ui/dist', emptyOutDir: true },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/login': 'http://localhost:8080',
      '/logout': 'http://localhost:8080',
    },
  },
})
