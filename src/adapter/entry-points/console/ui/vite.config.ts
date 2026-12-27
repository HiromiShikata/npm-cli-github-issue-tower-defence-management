import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import {
  toClassicMermaidFrameHtml,
  toVersionedMermaidFrameHtml,
} from './src/features/console/lib/mermaidFrameClassicScript';
import { injectConsoleBundleVersionMeta } from './src/features/console/lib/consoleBundleVersionMeta';
import { deferConsoleBundleUntilPreviewVideo } from './src/features/console/lib/consoleBundleBoot';
import {
  CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY,
  CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
  consoleOpenedItemMediaPreviewBeforeBundle,
} from './src/features/console/lib/consoleOpenedItemMediaPreview';

const MERMAID_FRAME_MODE = 'mermaid-frame';
const SERVICE_WORKER_PUSH_MODE = 'service-worker-push';

const classicMermaidFrameScript = {
  name: 'classic-mermaid-frame-script',
  apply: 'build' as const,
  transformIndexHtml: {
    order: 'post' as const,
    handler: toClassicMermaidFrameHtml,
  },
};

const MERMAID_FRAME_HTML_FILE = 'mermaid-frame.html';
const MERMAID_FRAME_SCRIPT_FILE = 'assets/mermaid-frame.js';

const versionedMermaidFrameScript = {
  name: 'versioned-mermaid-frame-script',
  apply: 'build' as const,
  enforce: 'post' as const,
  generateBundle: {
    order: 'post' as const,
    handler: (
      _options: unknown,
      bundle: Record<string, { type: string; code?: string; source?: unknown }>,
    ) => {
      const script = bundle[MERMAID_FRAME_SCRIPT_FILE];
      const document = bundle[MERMAID_FRAME_HTML_FILE];
      if (
        script === undefined ||
        script.code === undefined ||
        document === undefined ||
        typeof document.source !== 'string'
      ) {
        throw new Error(
          'The Mermaid frame build did not emit both its document and its script',
        );
      }
      const version = createHash('sha256')
        .update(script.code)
        .digest('base64url')
        .slice(0, 16);
      document.source = toVersionedMermaidFrameHtml(document.source, version);
    },
  },
};

const consoleOpenedItemMediaPreviewScript = {
  name: 'console-opened-item-media-preview-script',
  transformIndexHtml: {
    handler: (html: string) =>
      html.replace(
        '<!-- console-opened-item-media-preview -->',
        () =>
          `<script>(${consoleOpenedItemMediaPreviewBeforeBundle.toString()})(${JSON.stringify(CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY)}, ${JSON.stringify(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID)});</script>`,
      ),
  },
};

const consoleBundleBootScript = {
  name: 'console-bundle-boot-script',
  apply: 'build' as const,
  transformIndexHtml: {
    order: 'post' as const,
    handler: deferConsoleBundleUntilPreviewVideo,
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
  const isServiceWorkerPushBuild = mode === SERVICE_WORKER_PUSH_MODE;
  if (isServiceWorkerPushBuild) {
    return {
      root: path.resolve(__dirname),
      build: {
        outDir: path.resolve(__dirname, '../ui-dist'),
        emptyOutDir: false,
        rollupOptions: {
          input: path.resolve(__dirname, 'src/consolePush.serviceWorker.ts'),
          output: { format: 'iife', entryFileNames: 'console-push-worker.js' },
        },
      },
      plugins: [
        {
          name: 'write-combined-console-service-worker',
          writeBundle: (
            _options: unknown,
            bundle: Record<string, { fileName: string }>,
          ) => {
            const entry = Object.values(bundle)[0];
            if (entry === undefined)
              throw new Error('Service worker bundle missing');
            const publicWorker = readFileSync(
              path.resolve(__dirname, 'public/sw.js'),
              'utf8',
            );
            const emitted = readFileSync(
              path.resolve(__dirname, '../ui-dist', entry.fileName),
              'utf8',
            );
            writeFileSync(
              path.resolve(__dirname, '../ui-dist/sw.js'),
              `${publicWorker}\n${emitted}`,
            );
          },
        },
      ],
    };
  }
  return {
    define: { __CONSOLE_BUNDLE_VERSION__: JSON.stringify(packageJson.version) },
    root: path.resolve(__dirname),
    base: '/',
    plugins: [
      react(),
      tailwindcss(),
      consoleBundleVersionMeta,
      consoleOpenedItemMediaPreviewScript,
      ...(isMermaidFrameBuild || isServiceWorkerPushBuild
        ? []
        : [consoleBundleBootScript]),
      ...(isMermaidFrameBuild
        ? [classicMermaidFrameScript, versionedMermaidFrameScript]
        : []),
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
