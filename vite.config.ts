import { defineConfig, loadEnv } from 'vite'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiTarget = env.VITE_API_TARGET

  // Local pilot build only (VITE_PILOT_MODE=1, set by the pilot launcher):
  // a Content-Security-Policy that keeps the browser on 127.0.0.1, so web
  // fonts, flag images and any third-party script are not fetched from the
  // internet. Normal builds are unchanged.
  const pilotCsp = env.VITE_PILOT_MODE === '1'
    ? (() => {
        const api = new URL(env.VITE_API_URL || 'http://127.0.0.1:39125').origin
        return [
          "default-src 'self'", "base-uri 'self'", "object-src 'none'", "form-action 'self'",
          "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
          `img-src 'self' data: blob: ${api}`, `connect-src 'self' ${api}`,
          `frame-src 'self' blob: ${api}`, "worker-src 'self' blob:",
        ].join('; ')
      })()
    : null

  return {
    plugins: [
      react(),
      tailwindcss(),
      ...(pilotCsp
        ? [{
            name: 'tempworks-pilot-csp',
            transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: pilotCsp }, injectTo: 'head-prepend' as const }],
          }]
        : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    assetsInclude: ['**/*.svg', '**/*.csv'],

    server: {
      proxy: apiTarget
        ? {
            '/api': { target: apiTarget, changeOrigin: true, secure: true },
            '/uploads': { target: apiTarget, changeOrigin: true, secure: true },
          }
        : {},
    },

    preview: {
      host: '0.0.0.0',
      port: 8080,
      allowedHosts: [
        'monkfish-app-dtv2k.ondigitalocean.app',
        'whale-app-j7j64.ondigitalocean.app',
      ],
    },
  }
})
