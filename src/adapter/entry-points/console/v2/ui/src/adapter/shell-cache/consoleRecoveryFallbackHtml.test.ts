import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { CONSOLE_VERSION_STORAGE_KEY } from '../../domain/ConsoleVersion';
import { PROJECT_TAB_URL_SEGMENTS } from '../../domain/ProjectTabUrlSegment';

describe('index.html console recovery fallback', () => {
  it('executes the inline fallback and preserves an already-rendered root', async () => {
    const indexPath = fileURLToPath(
      new URL('../../../index.html', import.meta.url),
    );
    const html = await readFile(indexPath, 'utf8');
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      url: 'http://localhost:4173/v2/projects/demo/stories',
    });

    try {
      const config = JSON.parse(
        dom.window.document.querySelector('#console-recovery-config')
          ?.textContent ?? '{}',
      ) as { tabSegments?: string[] };
      expect(config.tabSegments).toEqual(
        Object.values(PROJECT_TAB_URL_SEGMENTS),
      );
      const error = new Error('bundle failed');
      dom.window.dispatchEvent(new dom.window.ErrorEvent('error', { error }));
      expect(
        [...dom.window.document.querySelectorAll('#root button')].map(
          (button) => button.textContent,
        ),
      ).toEqual(['Open V1', 'Reload']);
      expect(consoleError).toHaveBeenCalledWith(error);
      dom.window.document
        .querySelector<HTMLButtonElement>('#root button')
        ?.click();
      expect(dom.window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY)).toBe(
        'v1',
      );

      const healthyDom = new JSDOM(html, {
        runScripts: 'dangerously',
        url: 'http://localhost:4173/v2/projects/demo/stories',
      });
      healthyDom.window.document
        .querySelector('#root')
        ?.append('already rendered');
      healthyDom.window.dispatchEvent(
        new healthyDom.window.ErrorEvent('error', { error }),
      );
      expect(
        healthyDom.window.document.querySelectorAll('#root button'),
      ).toHaveLength(0);
      healthyDom.window.close();
    } finally {
      dom.window.close();
      consoleError.mockRestore();
    }
  });
});
