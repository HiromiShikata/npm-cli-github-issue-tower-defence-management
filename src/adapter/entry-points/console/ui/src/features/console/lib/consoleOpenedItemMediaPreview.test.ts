import {
  CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
  consoleOpenedItemMediaPreviewBeforeBundle,
  removeConsoleOpenedItemMediaPreview,
  removeConsoleOpenedItemMediaPreviewSources,
} from './consoleOpenedItemMediaPreview';
import type { ConsoleOpenedItemMediaPageRecord } from './consoleOpenedItemMediaPreview';

const records = (media: ConsoleOpenedItemMediaPageRecord['media']): string => JSON.stringify([{ pageLocation: `${window.location.pathname}${window.location.hash}`, viewportWidth: window.innerWidth, media }]);

describe('console opened item media preview', () => {
  beforeEach(() => { document.body.innerHTML = '<main id="root"></main>'; window.localStorage.clear(); delete window.consoleOpenedItemStartedVideo; });
  afterEach(() => { removeConsoleOpenedItemMediaPreview(); jest.restoreAllMocks(); });

  it('is self-contained when evaluated from its function source', () => {
    const evaluate = new Function('window', 'document', 'location', `return (${consoleOpenedItemMediaPreviewBeforeBundle.toString()})(arguments[0], arguments[1]);`);
    window.localStorage.setItem('preview-records', records([{ kind: 'video', source: '/api/media?url=v', left: 10, top: 20, width: 300, height: 200 }]));
    evaluate(window, CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID, window.location);
    expect(document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID)).not.toBeNull();
  });

  it.each([
    ['matching record', records([{ kind: 'video', source: '/api/media?url=v', left: 10, top: 20, width: 300, height: 200 }]), 1],
    ['matching image', records([{ kind: 'image', source: '/api/img?url=i', left: 11, top: 21, width: 301, height: 201 }]), 1],
    ['wrong viewport', JSON.stringify([{ pageLocation: `${window.location.pathname}${window.location.hash}`, viewportWidth: window.innerWidth + 1, media: [{ kind: 'video', source: '/api/media?url=v', left: 0, top: 0, width: 1, height: 1 }] }]), 0],
    ['other page', JSON.stringify([{ pageLocation: '/other', viewportWidth: window.innerWidth, media: [{ kind: 'video', source: '/api/media?url=v', left: 0, top: 0, width: 1, height: 1 }] }]), 0],
  ])('handles %s', (_name, stored, count) => {
    window.localStorage.setItem('records', stored);
    consoleOpenedItemMediaPreviewBeforeBundle('records', CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID);
    expect(document.querySelectorAll(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} video, #${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID} img`)).toHaveLength(count);
  });

  it('filters sources and exposes the first preview video', () => {
    window.localStorage.setItem('records', records([
      { kind: 'video', source: '/api/media?url=v', left: 10, top: 20, width: 300, height: 200 },
      { kind: 'image', source: '/api/img?url=i', left: 11, top: 21, width: 301, height: 201 },
      { kind: 'video', source: 'https://example.com/video', left: 12, top: 22, width: 302, height: 202 },
    ]));
    consoleOpenedItemMediaPreviewBeforeBundle('records', 'preview');
    expect(document.querySelectorAll('#preview video, #preview img')).toHaveLength(2);
    expect(window.consoleOpenedItemStartedVideo).toBe(document.querySelector('#preview video'));
  });

  it('warns without throwing for invalid data', () => {
    window.localStorage.setItem('records', '{');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => consoleOpenedItemMediaPreviewBeforeBundle('records', 'preview')).not.toThrow();
    expect(warning).toHaveBeenCalled();
    expect(document.getElementById('preview')).toBeNull();
  });

  it('removes selected sources and then removes the empty preview', () => {
    window.localStorage.setItem('records', records([{ kind: 'image', source: '/api/img?url=i', left: 1, top: 2, width: 3, height: 4 }, { kind: 'video', source: '/api/media?url=v', left: 5, top: 6, width: 7, height: 8 }]));
    consoleOpenedItemMediaPreviewBeforeBundle('records', 'preview');
    removeConsoleOpenedItemMediaPreviewSources(['/api/img?url=i']);
    expect(document.querySelectorAll('#preview video, #preview img')).toHaveLength(1);
    removeConsoleOpenedItemMediaPreviewSources(['/api/media?url=v']);
    expect(document.getElementById('preview')).toBeNull();
  });

  it.each(['pointerdown', 'keydown', 'wheel'])('removes the preview on %s', (eventName) => {
    window.localStorage.setItem('records', records([{ kind: 'image', source: '/api/img?url=i', left: 1, top: 2, width: 3, height: 4 }]));
    consoleOpenedItemMediaPreviewBeforeBundle('records', 'preview');
    document.dispatchEvent(new Event(eventName));
    expect(document.getElementById('preview')).toBeNull();
  });

  it.each(['hashchange', 'popstate'])('removes the preview on %s', (eventName) => {
    window.localStorage.setItem('records', records([{ kind: 'image', source: '/api/img?url=i', left: 1, top: 2, width: 3, height: 4 }]));
    consoleOpenedItemMediaPreviewBeforeBundle('records', 'preview');
    window.dispatchEvent(new Event(eventName));
    expect(document.getElementById('preview')).toBeNull();
  });
});
