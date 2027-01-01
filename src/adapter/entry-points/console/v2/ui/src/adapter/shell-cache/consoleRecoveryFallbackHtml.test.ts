/** @vitest-environment jsdom */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CONSOLE_VERSION_STORAGE_KEY } from '../../domain/ConsoleVersion';
import { PROJECT_TAB_URL_SEGMENTS } from '../../domain/ProjectTabUrlSegment';

describe('index.html console recovery fallback', () => {
  it('executes the inline fallback and preserves an already-rendered root', async () => {
    const html = await readFile(resolve(process.cwd(), 'index.html'), 'utf8');
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.documentElement.replaceWith(parsed.documentElement);
    const inlineScript = [...document.scripts].find(
      (script) => !script.src && script.type !== 'application/json',
    );
    if (!inlineScript?.textContent) throw new Error('Inline script not found');
    Reflect.get(window, 'eval')(inlineScript.textContent);

    try {
      const config = JSON.parse(
        document.querySelector('#console-recovery-config')?.textContent ?? '{}',
      ) as { tabSegments?: string[] };
      expect(config.tabSegments).toEqual(
        Object.values(PROJECT_TAB_URL_SEGMENTS),
      );
      const error = new Error('bundle failed');
      window.dispatchEvent(new ErrorEvent('error', { error }));
      expect(
        [...document.querySelectorAll('#root button')].map(
          (button) => button.textContent,
        ),
      ).toEqual(['Open V1', 'Reload']);
      expect(consoleError).toHaveBeenCalledWith(error);
      document.querySelector<HTMLButtonElement>('#root button')?.click();
      expect(window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY)).toBe(
        'v1',
      );

      const healthyDocument = new DOMParser().parseFromString(
        html,
        'text/html',
      );
      document.documentElement.replaceWith(healthyDocument.documentElement);
      const healthyInlineScript = [...document.scripts].find(
        (script) => !script.src && script.type !== 'application/json',
      );
      if (!healthyInlineScript?.textContent)
        throw new Error('Inline script not found');
      Reflect.get(window, 'eval')(healthyInlineScript.textContent);
      document.querySelector('#root')?.append('already rendered');
      window.dispatchEvent(new ErrorEvent('error', { error }));
      expect(document.querySelectorAll('#root button')).toHaveLength(0);
    } finally {
      consoleError.mockRestore();
    }
  });
});
