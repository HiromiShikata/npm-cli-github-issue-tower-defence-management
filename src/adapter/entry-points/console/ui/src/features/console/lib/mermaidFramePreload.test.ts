import { MERMAID_FRAME_SCRIPT_URL } from './mermaidFrameDocumentLoader';
import {
  MERMAID_FRAME_PRELOAD_DELAY_MS,
  preloadMermaidFrame,
} from './mermaidFramePreload';

describe('preloadMermaidFrame', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    document.body.innerHTML = '';
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('fetches the Mermaid frame script once without reading or mounting it', async () => {
    const responseText = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/javascript' },
      text: responseText,
    }) as unknown as typeof fetch;
    const scheduled: { callback: () => void; delayMs: number }[] = [];
    preloadMermaidFrame({
      document,
      isOnline: () => true,
      schedule: (callback, delayMs) => scheduled.push({ callback, delayMs }),
    });

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].delayMs).toBe(MERMAID_FRAME_PRELOAD_DELAY_MS);
    scheduled[0].callback();
    await Promise.resolve();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(MERMAID_FRAME_SCRIPT_URL);
    expect(responseText).not.toHaveBeenCalled();
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
  });

  it('does nothing while the device is offline', async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    preloadMermaidFrame({
      document,
      isOnline: () => false,
      schedule: (callback) => callback(),
    });

    await Promise.resolve();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
