import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Development only: the page and the API then share one address (like in production), so the login cookie works
    // BOOKS_API says where the API runs when it is not on port 4000 (for example the in-memory Books demo on 4100)
    proxy: {
      '/api': process.env.BOOKS_API ?? 'http://localhost:4000',
    },
  },
})
