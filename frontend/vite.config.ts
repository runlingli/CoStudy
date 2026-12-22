import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Backend address priority: shell environment > frontend/.env.local > local default
// Teammates write frontend/.env.local once (git ignored), then only run npm run dev:web
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backend = process.env.BACKEND_URL || env.BACKEND_URL || 'http://localhost:3000'
  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: true,
      proxy: { '/api': backend },
    },
  }
})
