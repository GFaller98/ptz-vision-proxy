/// <reference types="vitest/config" />
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The API runs on :8080 (uvicorn or the dev container). Override with PTZ_API=http://host:port pnpm dev.
const api = process.env.PTZ_API ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [
    // Must come before react(): it generates src/routeTree.gen.ts and splits route code.
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  server: {
    port: 5173,
    proxy: { '/api': { target: api, changeOrigin: false, ws: true } },
  },
  build: {
    outDir: 'dist',
    // Pictures and the logo are tiny; keep them as files so the CSP stays simple.
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        // Libraries change less often than app code; separate chunks keep them cached across releases.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/]/ },
            {
              name: 'ui',
              test: /node_modules[\\/](radix-ui|@radix-ui|cmdk|sonner|lucide-react|@floating-ui)[\\/]/,
            },
            { name: 'zod', test: /node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.ts',
    css: false,
    restoreMocks: true,
  },
});
