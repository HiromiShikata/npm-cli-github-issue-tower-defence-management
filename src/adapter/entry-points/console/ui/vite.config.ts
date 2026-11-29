import path from 'node:path';
import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { toClassicMermaidFrameHtml } from './src/features/console/lib/mermaidFrameClassicScript';
import { injectConsoleBundleVersionMeta } from './src/features/console/lib/consoleBundleVersionMeta';

const MERMAID_FRAME_MODE = 'mermaid-frame';

const classicMermaidFrameScript = {
  name: 'classic-mermaid-frame-script',
  apply: 'build' as const,
  transformIndexHtml: {
    order: 'post' as const,
    handler: toClassicMermaidFrameHtml,
  },
};

export default defineConfig(({ mode }) => {
  const packageJson = JSON.parse(
    readFileSync(
      path.resolve(__dirname, '../../../../..', 'package.json'),
      'utf8',
    ),
  ) as { version: string };
  const consoleBundleVersionMeta = {
    name: 'console-bundle-version-meta',
    apply: 'build' as const,
    transformIndexHtml: {
      handler: (html: string) =>
        injectConsoleBundleVersionMeta(html, packageJson.version),
    },
  };
  const isMermaidFrameBuild = mode === MERMAID_FRAME_MODE;
  return {
    define: { __CONSOLE_BUNDLE_VERSION__: JSON.stringify(packageJson.version) },
    root: path.resolve(__dirname),
    base: '/',
    plugins: [
      react(),
      tailwindcss(),
      consoleBundleVersionMeta,
      ...(isMermaidFrameBuild ? [classicMermaidFrameScript] : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    build: {
      outDir: path.resolve(__dirname, '../ui-dist'),
      emptyOutDir: !isMermaidFrameBuild,
      rollupOptions: {
        input: isMermaidFrameBuild
          ? { 'mermaid-frame': path.resolve(__dirname, 'mermaid-frame.html') }
          : { index: path.resolve(__dirname, 'index.html') },
        output: {
          format: isMermaidFrameBuild ? 'iife' : 'es',
          entryFileNames: isMermaidFrameBuild
            ? 'assets/mermaid-frame.js'
            : 'assets/[name]-[hash].js',
          ...(isMermaidFrameBuild
            ? { codeSplitting: false }
            : {
                advancedChunks: {
                  groups: [
                    {
                      name: 'library',
                      test: /[\\/]node_modules[\\/]/,
                    },
                  ],
                },
                chunkFileNames: 'assets/[name]-[hash].js',
              }),
        },
      },
      ...(isMermaidFrameBuild
        ? {}
        : {
            modulePreload: {
              resolveDependencies: (
                _filename: string,
                dependencies: string[],
              ) =>
                dependencies.toSorted((left, right) => {
                  const leftIsLibrary = left.includes('/library-');
                  const rightIsLibrary = right.includes('/library-');
                  return Number(rightIsLibrary) - Number(leftIsLibrary);
                }),
            },
          }),
    },
  };
});
