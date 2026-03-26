import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // data: URLs break esbuild dep pre-bundling (path gets joined with cwd)
      'node-fetch': path.resolve(__dirname, 'src/shims/node-fetch.ts'),
    },
  },
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react-dom') || id.includes('/react/')) return 'react-vendor'
            if (id.includes('@copilotkit/react-ui')) return 'copilotkit-ui'
            if (id.includes('@copilotkit/react-core')) return 'copilotkit-core'
            if (id.includes('@copilotkit')) return 'copilotkit-shared'
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('error', (err, _req, res) => {
            if (!res.headersSent && 'writeHead' in res) {
              ;(res as import('http').ServerResponse).writeHead(503, { 'Content-Type': 'application/json' })
              ;(res as import('http').ServerResponse).end(JSON.stringify({ code: 'API_NOT_READY', message: 'API server is starting…' }))
            }
          })
        },
      },
    },
  },
})
