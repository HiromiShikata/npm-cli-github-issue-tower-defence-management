import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';
import { createShellCachePwaOptions } from './src/adapter/shell-cache/shellCachePwaOptions';

export default defineConfig({
  base: '/v2/',
  server: { fs: { allow: ['..'] } },
  plugins: [react(), tailwindcss(), VitePWA(createShellCachePwaOptions())],
  resolve: { alias: { '@': resolve(__dirname, 'src') } },
  build: {
    outDir: 'dist',
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    environment: 'node',
  },
});
