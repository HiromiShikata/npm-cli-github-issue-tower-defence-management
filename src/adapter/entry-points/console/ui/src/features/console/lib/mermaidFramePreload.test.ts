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

  it('does not load or mount the Mermaid frame during background preload', () => {
    const loadDocument = jest
      .spyOn(mermaidFrameDocumentLoader, 'loadMermaidFrameDocument')
      .mockResolvedValue('<html></html>');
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

    expect(findPreloadFrames()).toHaveLength(0);
    expect(loadDocument).not.toHaveBeenCalled();
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
  });

  it('does nothing while the device is offline', () => {
    preloadMermaidFrame({
      document,
      isOnline: () => false,
      schedule: (callback) => callback(),
    });

    expect(findPreloadFrames()).toHaveLength(0);
  });

  it('does not build or mount a frame while a Mermaid diagram is mounted', () => {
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

    expect(findPreloadFrames()).toHaveLength(0);

    diagram.remove();
    expect(findPreloadFrames()).toHaveLength(0);
  });

  it('reschedules while a Mermaid diagram is mounted and appends after it is removed', () => {
    const loadDocument = jest
      .spyOn(mermaidFrameDocumentLoader, 'loadMermaidFrameDocument')
      .mockResolvedValue('<html></html>');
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
    const frames = findPreloadFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute('src')).toBe(MERMAID_FRAME_SOURCE);
  });
});
