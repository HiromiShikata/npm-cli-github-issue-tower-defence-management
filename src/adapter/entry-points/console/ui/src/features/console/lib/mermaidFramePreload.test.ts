import * as mermaidFrameDocumentLoader from './mermaidFrameDocumentLoader';
import {
  MERMAID_FRAME_PRELOAD_DELAY_MS,
  MERMAID_FRAME_PRELOAD_TITLE,
  preloadMermaidFrame,
} from './mermaidFramePreload';
import { MERMAID_FRAME_SOURCE } from './mermaidFrameSource';

const findPreloadFrames = (): HTMLIFrameElement[] =>
  Array.from(document.querySelectorAll('iframe')).filter(
    (frame) => frame.title === MERMAID_FRAME_PRELOAD_TITLE,
  );

describe('preloadMermaidFrame', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loads the Mermaid frame once in the same isolated sandbox the diagrams use', () => {
    const scheduled: { callback: () => void; delayMs: number }[] = [];
    preloadMermaidFrame({
      document,
      isOnline: () => true,
      schedule: (callback, delayMs) => scheduled.push({ callback, delayMs }),
    });

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].delayMs).toBe(MERMAID_FRAME_PRELOAD_DELAY_MS);
    expect(findPreloadFrames()).toHaveLength(0);

    scheduled[0].callback();

    const frames = findPreloadFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute('src')).toBe(MERMAID_FRAME_SOURCE);
    expect(frames[0].getAttribute('sandbox')).toBe('allow-scripts');
    expect(frames[0].hidden).toBe(true);
    expect(frames[0].getAttribute('aria-hidden')).toBe('true');
  });

  it('does nothing while the device is offline', () => {
    preloadMermaidFrame({
      document,
      isOnline: () => false,
      schedule: (callback) => callback(),
    });

    expect(findPreloadFrames()).toHaveLength(0);
  });

  it.each(['pointerdown', 'keydown'] as const)(
    'reschedules without loading after %s activity',
    (eventType) => {
      const loadDocument = jest
        .spyOn(mermaidFrameDocumentLoader, 'loadMermaidFrameDocument')
        .mockResolvedValue({ receiverDocument: '<html></html>', script: '' });
      const scheduled: { callback: () => void; delayMs: number }[] = [];
      preloadMermaidFrame({
        document,
        isOnline: () => true,
        schedule: (callback, delayMs) => scheduled.push({ callback, delayMs }),
      });

      document.dispatchEvent(new Event(eventType));
      scheduled[0].callback();

      expect(loadDocument).not.toHaveBeenCalled();
      expect(findPreloadFrames()).toHaveLength(0);
      expect(scheduled).toHaveLength(2);
      expect(scheduled[1].delayMs).toBe(MERMAID_FRAME_PRELOAD_DELAY_MS);

      scheduled[1].callback();

      expect(loadDocument).toHaveBeenCalledTimes(1);
      expect(findPreloadFrames()).toHaveLength(1);
    },
  );

  it('reschedules while a Mermaid diagram is mounted and appends after it is removed', () => {
    const loadDocument = jest
      .spyOn(mermaidFrameDocumentLoader, 'loadMermaidFrameDocument')
      .mockResolvedValue({ receiverDocument: '<html></html>', script: '' });
    const scheduled: { callback: () => void; delayMs: number }[] = [];
    const diagram = document.createElement('div');
    diagram.className = 'console-mermaid';
    document.body.appendChild(diagram);

    preloadMermaidFrame({
      document,
      isOnline: () => true,
      schedule: (callback, delayMs) => scheduled.push({ callback, delayMs }),
    });

    scheduled[0].callback();

    expect(loadDocument).toHaveBeenCalledTimes(1);
    expect(findPreloadFrames()).toHaveLength(0);
    expect(scheduled).toHaveLength(2);
    expect(scheduled[1].delayMs).toBe(MERMAID_FRAME_PRELOAD_DELAY_MS);

    diagram.remove();
    scheduled[1].callback();

    expect(loadDocument).toHaveBeenCalledTimes(2);
    expect(findPreloadFrames()).toHaveLength(1);
  });
});
