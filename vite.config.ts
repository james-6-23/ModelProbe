/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, './package.json'), 'utf8'),
) as { version: string };

const resolvedAppVersion = process.env.RELEASE_VERSION?.trim() || pkg.version;

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(resolvedAppVersion),
  },
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(import.meta.dirname, './src') },
      {
        find: /^@lobehub\/ui(\/icons)?$/,
        replacement: path.resolve(
          import.meta.dirname,
          './src/lib/lobeUiShim.tsx',
        ),
      },
    ],
  },
  optimizeDeps: {
    // These are mostly reached through dynamic `import()` in lazily loaded
    // windows (About, updater, markdown links), so the dep scanner can miss
    // them. Discovered mid-session, they trigger a re-optimize that leaves the
    // already-transformed modules pointing at a stale `?v=` hash: the import
    // then 504s and, in the About window, every link row silently dies.
    include: [
      '@tauri-apps/api/app',
      '@tauri-apps/api/core',
      '@tauri-apps/api/event',
      '@tauri-apps/api/window',
      '@tauri-apps/plugin-opener',
      '@tauri-apps/plugin-process',
      '@tauri-apps/plugin-updater',
    ],
  },
  // Tauri prints its own output; don't let Vite wipe it.
  clearScreen: false,
  server: {
    port: 1420,
    // tauri.conf devUrl points at 1420 — silently moving ports breaks the app.
    strictPort: true,
    watch: {
      // Rust sources and cargo output churn constantly during `tauri dev`.
      ignored: ['**/src-tauri/**', '**/target/**'],
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    server: {
      deps: {
        inline: ['@lobehub/icons'],
      },
    },
  },
});
