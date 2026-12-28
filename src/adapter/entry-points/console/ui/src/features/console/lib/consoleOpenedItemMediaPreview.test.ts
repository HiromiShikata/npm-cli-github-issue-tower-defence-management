import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { ConsoleOpenedItemMediaPageRecord } from './consoleOpenedItemMediaPreview';
import {
  CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
  consoleOpenedItemMediaPreviewBeforeBundle,
  removeConsoleOpenedItemMediaPreview,
  removeConsoleOpenedItemMediaPreviewSources,
} from './consoleOpenedItemMediaPreview';

const records = (media: ConsoleOpenedItemMediaPageRecord['media']): string =>
  JSON.stringify([
    {
      pageLocation: `${window.location.pathname}${window.location.hash}`,
      viewportWidth: window.innerWidth,
      media,
    },
  ]);

const uninstrumentedPreviewSource = (): string => {
  const source = fs.readFileSync(
    path.join(__dirname, 'consoleOpenedItemMediaPreview.ts'),
    'utf8',
  );
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: {
    consoleOpenedItemMediaPreviewBeforeBundle?: (
      storageKey: string,
      previewId: string,
    ) => void;
  } = {};
  new Function('exports', transpiled)(exports);
  if (exports.consoleOpenedItemMediaPreviewBeforeBundle === undefined) {
    throw new Error(
      'consoleOpenedItemMediaPreviewBeforeBundle was not exported',
    );
  }
  return exports.consoleOpenedItemMediaPreviewBeforeBundle.toString();
};

describe('console opened item media preview', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="root"></main>';
    window.localStorage.clear();
    delete window.consoleOpenedItemStartedVideo;
  });
  afterEach(() => {
    removeConsoleOpenedItemMediaPreview();
    jest.restoreAllMocks();
  });

  it('is self-contained when evaluated from its function source', () => {
    const evaluate = new Function(
      'storageKey',
      'previewId',
      `(${uninstrumentedPreviewSource()})(storageKey, previewId);`,
    );
    window.localStorage.setItem(
      'preview-records',
      records([
        {
          kind: 'video',
          source: '/api/media?url=v',
          left: 10,
          top: 20,
          width: 300,
          height: 200,
        },
      ]),
    );
    evaluate('preview-records', CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID);
    expect(
      document.querySelectorAll(
        `#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video`,
      ),
    ).toHaveLength(1);
    expect(
      document.querySelector(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video`),
    ).toHaveAttribute('src', '/api/media?url=v');
  });

  it.each([
    [
      'matching record',
      records([
        {
          kind: 'video',
          source: '/api/media?url=v',
          left: 10,
          top: 20,
          width: 300,
          height: 200,
        },
      ]),
      1,
    ],
    [
      'matching image',
      records([
        {
          kind: 'image',
          source: '/api/img?url=i',
          left: 11,
          top: 21,
          width: 301,
          height: 201,
        },
      ]),
      1,
    ],
    [
      'wrong viewport',
      JSON.stringify([
        {
          pageLocation: `${window.location.pathname}${window.location.hash}`,
          viewportWidth: window.innerWidth + 1,
          media: [
            {
              kind: 'video',
              source: '/api/media?url=v',
              left: 0,
              top: 0,
              width: 1,
              height: 1,
            },
          ],
        },
      ]),
      0,
    ],
    [
      'other page',
      JSON.stringify([
        {
          pageLocation: '/other',
          viewportWidth: window.innerWidth,
          media: [
            {
              kind: 'video',
              source: '/api/media?url=v',
              left: 0,
              top: 0,
              width: 1,
              height: 1,
            },
          ],
        },
      ]),
      0,
    ],
  ])('handles %s', (_name, stored, count) => {
    window.localStorage.setItem('records', stored);
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    expect(
      document.querySelectorAll(
        `#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video, #${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} img`,
      ),
    ).toHaveLength(count);
  });

  it('filters sources and exposes the first preview video', () => {
    window.localStorage.setItem(
      'records',
      records([
        {
          kind: 'video',
          source: '/api/media?url=v',
          left: 10,
          top: 20,
          width: 300,
          height: 200,
        },
        {
          kind: 'image',
          source: '/api/img?url=i',
          left: 11,
          top: 21,
          width: 301,
          height: 201,
        },
        {
          kind: 'video',
          source: 'https://example.com/video',
          left: 12,
          top: 22,
          width: 302,
          height: 202,
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    expect(
      document.querySelectorAll(
        `#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video, #${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} img`,
      ),
    ).toHaveLength(2);
    const previewMedia = document.querySelectorAll<
      HTMLVideoElement | HTMLImageElement
    >(
      `#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video, #${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} img`,
    );
    expect(
      Array.from(previewMedia).map((media) => ({
        maxWidth: media.style.maxWidth,
        maxHeight: media.style.maxHeight,
        margin: media.style.margin,
        boxSizing: media.style.boxSizing,
        width: media.style.width,
        height: media.style.height,
      })),
    ).toEqual([
      {
        maxWidth: 'none',
        maxHeight: 'none',
        margin: '0px',
        boxSizing: 'border-box',
        width: '300px',
        height: '200px',
      },
      {
        maxWidth: 'none',
        maxHeight: 'none',
        margin: '0px',
        boxSizing: 'border-box',
        width: '301px',
        height: '201px',
      },
    ]);
    expect(window.consoleOpenedItemStartedVideo).toBe(
      document.querySelector(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video`),
    );
  });

  it('clips each preview media element to its recorded visible inset', () => {
    window.localStorage.setItem(
      'records',
      records([
        {
          kind: 'video',
          source: '/api/media?url=v',
          left: 10,
          top: 20,
          width: 300,
          height: 200,
          visibleInset: { top: 4, right: 8, bottom: 12, left: 16 },
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    const preview = document.getElementById(
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    const media = preview?.querySelector('video');
    expect(preview?.style.overflow).toBe('visible');
    expect(media?.style.clipPath).toBe('inset(4px 8px 12px 16px)');
  });

  it('warns without throwing for invalid data', () => {
    window.localStorage.setItem('records', '{');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() =>
      consoleOpenedItemMediaPreviewBeforeBundle(
        'records',
        CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
      ),
    ).not.toThrow();
    expect(warning).toHaveBeenCalled();
    expect(
      document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
    ).toBeNull();
  });

  it('removes selected sources and then removes the empty preview', () => {
    window.localStorage.setItem(
      'records',
      records([
        {
          kind: 'image',
          source: '/api/img?url=i',
          left: 1,
          top: 2,
          width: 3,
          height: 4,
        },
        {
          kind: 'video',
          source: '/api/media?url=v',
          left: 5,
          top: 6,
          width: 7,
          height: 8,
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    removeConsoleOpenedItemMediaPreviewSources(['/api/img?url=i']);
    expect(
      document.querySelectorAll(
        `#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video, #${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} img`,
      ),
    ).toHaveLength(1);
    removeConsoleOpenedItemMediaPreviewSources(['/api/media?url=v']);
    expect(
      document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
    ).toBeNull();
  });

  it.each(['pointerdown', 'keydown', 'wheel'])(
    'removes the preview on %s',
    (eventName) => {
      window.localStorage.setItem(
        'records',
        records([
          {
            kind: 'image',
            source: '/api/img?url=i',
            left: 1,
            top: 2,
            width: 3,
            height: 4,
          },
        ]),
      );
      consoleOpenedItemMediaPreviewBeforeBundle(
        'records',
        CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
      );
      document.dispatchEvent(new Event(eventName));
      expect(
        document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
      ).toBeNull();
    },
  );

  it.each(['hashchange', 'popstate'])(
    'removes the preview on %s',
    (eventName) => {
      window.localStorage.setItem(
        'records',
        records([
          {
            kind: 'image',
            source: '/api/img?url=i',
            left: 1,
            top: 2,
            width: 3,
            height: 4,
          },
        ]),
      );
      consoleOpenedItemMediaPreviewBeforeBundle(
        'records',
        CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
      );
      window.dispatchEvent(new Event(eventName));
      expect(
        document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
      ).toBeNull();
    },
  );

  it('does not create a second preview for a different viewport after a preview exists', () => {
    window.localStorage.setItem(
      'records',
      records([
        {
          kind: 'video',
          source: '/api/media?url=first',
          left: 0,
          top: 0,
          width: 1,
          height: 1,
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    window.localStorage.setItem(
      'records',
      JSON.stringify([
        {
          pageLocation: `${window.location.pathname}${window.location.hash}`,
          viewportWidth: window.innerWidth + 1,
          media: [
            {
              kind: 'video',
              source: '/api/media?url=second',
              left: 0,
              top: 0,
              width: 1,
              height: 1,
            },
          ],
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    expect(
      document.querySelectorAll(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID}`),
    ).toHaveLength(1);
    expect(
      document.querySelector(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video`),
    ).toHaveAttribute('src', '/api/media?url=first');
  });

  it('leaves unrelated detail bodies untouched', () => {
    const unrelatedDetailBody = document.createElement('div');
    unrelatedDetailBody.className = 'console-detail-body';
    unrelatedDetailBody.innerHTML = '<span>unrelated content</span>';
    document.body.append(unrelatedDetailBody);
    const originalContent = unrelatedDetailBody.innerHTML;
    window.localStorage.setItem(
      'records',
      records([
        {
          kind: 'video',
          source: '/api/media?url=v',
          left: 0,
          top: 0,
          width: 1,
          height: 1,
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );
    expect(unrelatedDetailBody.innerHTML).toBe(originalContent);
  });
});
