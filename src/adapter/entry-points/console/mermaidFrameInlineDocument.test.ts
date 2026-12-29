/**
 * @jest-environment jsdom
 */
import vm from 'node:vm';
import {
  buildMermaidFrameReceiverDocument,
  MERMAID_FRAME_DOCUMENT_POLICY,
  MERMAID_FRAME_RECEIVER_SCRIPT,
  MERMAID_FRAME_SCRIPT_MESSAGE_TYPE,
  MERMAID_FRAME_SCRIPT_READY_MESSAGE_TYPE,
  toInlineScriptText,
} from './mermaidFrameInlineDocument';

describe('toInlineScriptText', () => {
  it('keeps a plain script as it is', () => {
    expect(toInlineScriptText('const a = 1;')).toBe('const a = 1;');
  });

  it('breaks every script end tag whatever its case so the script cannot end early', () => {
    expect(toInlineScriptText('a = "</script>"; b = "</SCRIPT >";')).toBe(
      'a = "<\\/script>"; b = "<\\/SCRIPT >";',
    );
  });

  it('breaks an HTML comment opener', () => {
    expect(toInlineScriptText('a = "<!--";')).toBe('a = "<\\!--";');
  });

  it('uses the line endings an HTML parser produces', () => {
    expect(toInlineScriptText('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });
});

describe('buildMermaidFrameReceiverDocument', () => {
  it('contains exactly the receiver script and never the body script', () => {
    const bodyScript = 'window.mermaidBodyWasHere = true;';
    const receiverDocument = buildMermaidFrameReceiverDocument();
    const parsedDocument = new DOMParser().parseFromString(
      receiverDocument,
      'text/html',
    );
    const scriptTexts = Array.from(
      parsedDocument.querySelectorAll('script'),
      (script) => script.textContent,
    );
    const policyMetaContents = Array.from(
      parsedDocument.querySelectorAll(
        'meta[http-equiv="Content-Security-Policy"]',
      ),
      (meta) => meta.getAttribute('content'),
    );

    expect(policyMetaContents).toEqual([MERMAID_FRAME_DOCUMENT_POLICY]);
    expect(scriptTexts).toEqual([
      toInlineScriptText(MERMAID_FRAME_RECEIVER_SCRIPT),
    ]);
    expect(receiverDocument).not.toContain(bodyScript);
    expect(MERMAID_FRAME_DOCUMENT_POLICY).toContain("connect-src 'none'");
    expect(MERMAID_FRAME_DOCUMENT_POLICY).toContain("default-src 'none'");
  });
});

type ReceiverHarness = {
  context: vm.Context;
  handlers: Array<(event: { source: object; data: unknown }) => void>;
  parent: { postMessage: jest.Mock };
  createElement: jest.Mock;
  appendChild: jest.Mock;
};

const createReceiverHarness = (): ReceiverHarness => {
  const handlers: Array<(event: { source: object; data: unknown }) => void> =
    [];
  const parent = { postMessage: jest.fn() };
  const window = {
    addEventListener: jest.fn(
      (
        _type: string,
        handler: (event: { source: object; data: unknown }) => void,
      ) => {
        handlers.push(handler);
      },
    ),
    parent,
  };
  const scriptElements: Array<{ textContent: string }> = [];
  const appendChild = jest.fn((element: { textContent: string }) => {
    scriptElements.push(element);
    vm.runInContext(element.textContent, context);
  });
  const createElement = jest.fn(() => ({ textContent: '' }));
  const context = vm.createContext({
    window,
    document: { createElement, head: { appendChild } },
  });

  vm.runInContext(MERMAID_FRAME_RECEIVER_SCRIPT, context);
  return { context, handlers, parent, createElement, appendChild };
};

describe('MERMAID_FRAME_RECEIVER_SCRIPT', () => {
  it('registers a message listener when the classic script runs', () => {
    const harness = createReceiverHarness();

    expect(harness.handlers).toHaveLength(1);
  });

  it.each([
    {
      name: 'a message from another source',
      source: {},
      data: {
        type: MERMAID_FRAME_SCRIPT_MESSAGE_TYPE,
        script: 'window.ran = true;',
      },
    },
    {
      name: 'a message with the wrong type',
      source: 'parent',
      data: { type: 'other', script: 'window.ran = true;' },
    },
    {
      name: 'a message without a string script',
      source: 'parent',
      data: { type: MERMAID_FRAME_SCRIPT_MESSAGE_TYPE, script: 42 },
    },
    {
      name: 'a non-object message',
      source: 'parent',
      data: null,
    },
  ])('ignores $name', ({ source, data }) => {
    const harness = createReceiverHarness();
    const eventSource = source === 'parent' ? harness.parent : source;

    harness.handlers[0]({ source: eventSource, data });

    expect(harness.createElement).not.toHaveBeenCalled();
    expect(harness.parent.postMessage).not.toHaveBeenCalled();
  });

  it('executes only the first valid parent script and acknowledges it once', () => {
    const harness = createReceiverHarness();
    const firstScript =
      'window.executedScripts = (window.executedScripts || 0) + 1;';
    const secondScript = 'window.executedScripts = 99;';

    harness.handlers[0]({
      source: harness.parent,
      data: { type: MERMAID_FRAME_SCRIPT_MESSAGE_TYPE, script: firstScript },
    });
    harness.handlers[0]({
      source: harness.parent,
      data: { type: MERMAID_FRAME_SCRIPT_MESSAGE_TYPE, script: secondScript },
    });

    expect(harness.createElement).toHaveBeenCalledTimes(1);
    expect(harness.appendChild).toHaveBeenCalledTimes(1);
    expect(harness.parent.postMessage).toHaveBeenCalledTimes(1);
    expect(harness.parent.postMessage).toHaveBeenCalledWith(
      { type: MERMAID_FRAME_SCRIPT_READY_MESSAGE_TYPE },
      '*',
    );
    expect(vm.runInContext('window.executedScripts', harness.context)).toBe(1);
  });
});
