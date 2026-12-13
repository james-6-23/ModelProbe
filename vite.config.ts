/// <reference types="vitest/config" />
import { defineConfig, normalizePath, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { toc } from '@lobehub/icons/es/toc';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, './package.json'), 'utf8'),
) as { version: string };

const resolvedAppVersion = process.env.RELEASE_VERSION?.trim() || pkg.version;

// Keep Lobe's model matching rules and their order. Its modelConfig normally
// imports ~100 brand barrels (including avatars, wordmarks and text variants).
// Resolve only those imports to the one SVG variant the model list displays.
function modelIconPlugin(): Plugin {
  const icons = new Map(toc.map((icon) => [icon.id, icon]));
  const prefix = '\0modelprobe:icon:';
  // These five uncommon marks account for >230 KB of SVG paths alone.
  const deferred = new Set([
    'Dolphin',
    'AionLabs',
    'NousResearch',
    'CogView',
    'LLaVA',
  ]);

  return {
    name: 'modelprobe-model-icons',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('../')) return;
      const from = normalizePath(importer).split('?')[0];
      if (!from.endsWith('/@lobehub/icons/es/features/modelConfig.mjs')) {
        return;
      }
      const id = /^\.\.\/(\w+)\/index\.mjs$/.exec(source)?.[1];
      if (id && icons.has(id)) return prefix + id;
    },
    load(id) {
      if (!id.startsWith(prefix)) return;
      const brand = icons.get(id.slice(prefix.length))!;
      const variant = brand.param.hasColor ? 'Color' : 'Mono';
      const specifier = JSON.stringify(
        `@lobehub/icons/es/${brand.id}/components/${variant}`,
      );
      const component = deferred.has(brand.id)
        ? `import { lazy } from 'react';
           import { Cpu } from 'lucide-react';
           const Icon = lazy(() => import(${specifier}).catch(() => ({ default: Cpu })));`
        : `import Icon from ${specifier};`;
      return `${component}
        export default Object.assign(Icon, { title: ${JSON.stringify(brand.title)} });`;
    },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(resolvedAppVersion),
  },
  plugins: [modelIconPlugin(), react()],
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
    // Apply the same resolution when prebundling the mapping for dev.
    rolldownOptions: { plugins: [modelIconPlugin()] },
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
