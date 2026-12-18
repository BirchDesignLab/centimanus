import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `npm run dev:web` serves the interface with live reload and passes /api on to a running inbox.
// The inbox refuses requests that name another origin, so the proxy drops that header: to the
// browser, the page and its API are one origin here too.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: {
    port: 5177,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.CENTIMANUS_PORT ?? 7717}`,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (req) => req.removeHeader('origin'))
        },
      },
    },
  },
})
