import { describe, expect, it } from 'vitest';
import { createShellCachePwaOptions } from './shellCachePwaOptions';

describe('createShellCachePwaOptions', () => {
  it('disables automatic service worker registration', () => {
    const options = createShellCachePwaOptions();

    expect(options.injectRegister).toBe(false);
  });

  it('keeps waiting workers and clients unchanged while cleaning old caches', () => {
    const options = createShellCachePwaOptions();

    expect(options.workbox).toMatchObject({
      skipWaiting: false,
      clientsClaim: false,
      cleanupOutdatedCaches: true,
    });
  });

  it('loads the shell cache activation handler', () => {
    const options = createShellCachePwaOptions();

    expect(options.workbox.importScripts).toEqual([
      'shell-cache-activation.js',
    ]);
  });

  it('declares the V2 standalone manifest and an SVG icon under V2', () => {
    const options = createShellCachePwaOptions();

    expect(options.manifest).toMatchObject({
      name: 'TDPM Console V2',
      start_url: '/v2/',
      scope: '/v2/',
      display: 'standalone',
    });
    expect(
      options.manifest.icons.some(
        (icon) => icon.src.startsWith('/v2/') && icon.src.endsWith('.svg'),
      ),
    ).toBe(true);
  });

  it('falls back to the V2 index and denies API navigation', () => {
    const options = createShellCachePwaOptions();
    const denylist = options.workbox.navigateFallbackDenylist;

    expect(options.workbox.navigateFallback).toBe('/v2/index.html');
    expect(
      denylist.some(
        (pattern) =>
          pattern instanceof RegExp &&
          pattern.test('/v2/api/projects') &&
          !pattern.test('/v2/projects/p/todo'),
      ),
    ).toBe(true);
  });

  it('does not cache API responses at runtime', () => {
    const options = createShellCachePwaOptions();

    expect(options.workbox.runtimeCaching).toEqual([]);
  });

  it('includes shell asset patterns for every required extension', () => {
    const options = createShellCachePwaOptions();
    const patterns = options.workbox.globPatterns;

    for (const extension of ['html', 'js', 'css', 'svg', 'webmanifest']) {
      expect(
        patterns.some((pattern) => pattern.includes(`**/*.${extension}`)),
      ).toBe(true);
    }
  });
});
