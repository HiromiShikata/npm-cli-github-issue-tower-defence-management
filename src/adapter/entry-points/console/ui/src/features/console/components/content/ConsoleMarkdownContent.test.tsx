import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID } from '../../lib/consoleOpenedItemMediaPreview';
import { sharedConsoleRequestPriorityGate } from '../../lib/consoleRequestPriorityGate';
import { ConsoleMarkdownContent } from './ConsoleMarkdownContent';

const multiLineCodeBody = [
  'Intro paragraph.',
  '',
  '```ts',
  'const first = 1;',
  'const second = first + 1;',
  '```',
].join('\n');

const multiLineCodeText = 'const first = 1;\nconst second = first + 1;\n';

const twoCodeBlocksBody = [
  '```ts',
  'const first = 1;',
  '```',
  '',
  'Between the blocks.',
  '',
  '```sh',
  'npm run build',
  'npm test',
  '```',
].join('\n');

describe('ConsoleMarkdownContent', () => {
  it('renders markdown body content', () => {
    const { container } = render(
      <ConsoleMarkdownContent body={'## Heading\n\n- bullet'} />,
    );
    expect(container.querySelector('h2')).not.toBeNull();
    expect(container.querySelector('li')).not.toBeNull();
  });

  it('renders markdown image attributes', async () => {
    const imageSource =
      'https://github.com/user-attachments/assets/diagram.png';
    const imageAlt = 'diagram';
    const { container } = render(
      <ConsoleMarkdownContent body={`![${imageAlt}](${imageSource})`} />,
    );

    await waitFor(() => {
      const image = container.querySelector('img');
      expect(image?.getAttribute('src')).toBe(imageSource);
      expect(image?.getAttribute('alt')).toBe(imageAlt);
    });
  });

  it('removes the loaded image from the cached media preview and keeps other media', async () => {
    const imageSource = '/api/img?url=diagram';
    const otherSource = '/api/media?url=clip';
    document.body.innerHTML = `<div id="${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID}"><img src="${imageSource}"><video src="${otherSource}"></video></div>`;

    const { container } = render(
      <ConsoleMarkdownContent body={`![diagram](${imageSource})`} />,
    );
    const image = await waitFor(() => {
      const element = container.querySelector('img');
      if (element === null) throw new Error('markdown image not mounted');
      return element;
    });

    fireEvent.load(image);

    await waitFor(() => {
      const preview = document.getElementById(
        CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
      );
      expect(preview?.querySelector(`img[src="${imageSource}"]`)).toBeNull();
      expect(
        preview?.querySelector(`video[src="${otherSource}"]`),
      ).not.toBeNull();
    });
  });

  it('does not reacquire the foreground media hold when the markdown parent rerenders unchanged', async () => {
    const beginForegroundMedia = jest.spyOn(
      sharedConsoleRequestPriorityGate,
      'beginForegroundMedia',
    );
    const imageSource =
      'https://github.com/user-attachments/assets/diagram.png';
    const attachmentKinds = new Map([[imageSource, 'image' as const]]);
    const { container, rerender } = render(
      <ConsoleMarkdownContent
        body={`![diagram](${imageSource})`}
        attachmentKinds={attachmentKinds}
      />,
    );

    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
    beginForegroundMedia.mockClear();

    rerender(
      <ConsoleMarkdownContent
        body={`![diagram](${imageSource})`}
        attachmentKinds={new Map(attachmentKinds)}
      />,
    );

    expect(beginForegroundMedia).toHaveBeenCalledTimes(0);
  });

  it('keeps an already shown image node when attachment kinds resolve again', async () => {
    const imageSource =
      'https://github.com/user-attachments/assets/diagram.png';
    const attachmentKinds = new Map([[imageSource, 'image' as const]]);
    const { container, rerender } = render(
      <ConsoleMarkdownContent
        body={`![diagram](${imageSource})`}
        attachmentKinds={attachmentKinds}
      />,
    );

    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
    const shownImage = container.querySelector('img');
    rerender(
      <ConsoleMarkdownContent
        body={`![diagram](${imageSource})`}
        attachmentKinds={new Map(attachmentKinds)}
      />,
    );

    expect(container.querySelector('img')).toBe(shownImage);
  });

  it('replaces shown markdown when the body changes', async () => {
    const firstImageSource =
      'https://github.com/user-attachments/assets/first.png';
    const secondImageSource =
      'https://github.com/user-attachments/assets/second.png';
    const { container, rerender } = render(
      <ConsoleMarkdownContent
        body={`![first](${firstImageSource})`}
        attachmentKinds={new Map([[firstImageSource, 'image' as const]])}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector('img')).toHaveAttribute(
        'src',
        firstImageSource,
      ),
    );
    rerender(
      <ConsoleMarkdownContent
        body={`![second](${secondImageSource})`}
        attachmentKinds={new Map([[secondImageSource, 'image' as const]])}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector('img')).toHaveAttribute(
        'src',
        secondImageSource,
      ),
    );
    expect(container.textContent).not.toContain('first');
  });

  it('preserves markdown image dimensions when mounting the image component', async () => {
    const imageSource =
      'https://github.com/user-attachments/assets/diagram.png';
    const { container } = render(
      <ConsoleMarkdownContent
        body={`<img src="${imageSource}" alt="diagram" width="100" height="200">`}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('img')).toHaveAttribute('width', '100');
      expect(container.querySelector('img')).toHaveAttribute('height', '200');
    });
  });

  it('renders a loading frame for a markdown image and removes it after load', async () => {
    const imageSource = 'data:image/png;base64,iVBORw0KGgo=';
    const { container, findByTestId } = render(
      <ConsoleMarkdownContent body={`![diagram](${imageSource})`} />,
    );

    const frame = await findByTestId('console-markdown-image-frame');
    expect(frame).toHaveTextContent('読み込み中');
    expect(frame).toHaveTextContent('diagram');
    const image = container.querySelector('img');
    expect(image).not.toBeNull();

    fireEvent.load(image as HTMLImageElement);

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="console-markdown-image-frame"]'),
      ).toBeNull();
      expect(image).not.toHaveAttribute('hidden');
    });
  });

  it('shows the empty message for a blank body', () => {
    const { getByText } = render(<ConsoleMarkdownContent body="   " />);
    expect(getByText('No description provided.')).toBeInTheDocument();
  });

  it('renders a mermaid fence via the diagram component', async () => {
    const { container } = render(
      <ConsoleMarkdownContent
        body={'intro\n\n```mermaid\ngraph TD; A-->B;\n```'}
      />,
    );
    await waitFor(() => {
      expect(
        container.querySelector('iframe.console-mermaid-frame'),
      ).not.toBeNull();
    });
  });

  it('decorates pull request and issue links via the reference renderer', async () => {
    const body =
      'See https://github.com/octo/repo/pull/7 and https://github.com/octo/repo/issues/9 for details.';
    const renderReferenceLink = jest.fn((href: string) => (
      <span className="decorated-reference" data-href={href}>
        decorated:{href}
      </span>
    ));
    const { container } = render(
      <ConsoleMarkdownContent
        body={body}
        renderReferenceLink={renderReferenceLink}
      />,
    );
    await waitFor(() => {
      expect(container.querySelectorAll('.decorated-reference').length).toBe(2);
    });
    const decoratedHrefs = Array.from(
      container.querySelectorAll('.decorated-reference'),
    ).map((node) => node.getAttribute('data-href'));
    expect(decoratedHrefs).toEqual([
      'https://github.com/octo/repo/pull/7',
      'https://github.com/octo/repo/issues/9',
    ]);
  });

  it('leaves non-issue links untouched', async () => {
    const body =
      'Docs at https://example.com/page and source https://github.com/octo/repo/blob/main/file.ts';
    const renderReferenceLink = jest.fn(() => (
      <span className="decorated-reference">decorated</span>
    ));
    const { container } = render(
      <ConsoleMarkdownContent
        body={body}
        renderReferenceLink={renderReferenceLink}
      />,
    );
    await waitFor(() => {
      const anchors = container.querySelectorAll('a[href]');
      expect(anchors.length).toBe(2);
    });
    expect(renderReferenceLink).not.toHaveBeenCalled();
    expect(container.querySelector('.decorated-reference')).toBeNull();
  });

  describe('code block copy control', () => {
    const writeText = jest.fn(async () => {});

    beforeEach(() => {
      writeText.mockClear();
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });
    });

    it('renders a copy control for a rendered code block', async () => {
      const { findAllByRole } = render(
        <ConsoleMarkdownContent body={multiLineCodeBody} />,
      );
      const buttons = await findAllByRole('button', { name: 'Copy code' });
      expect(buttons).toHaveLength(1);
    });

    it('copies the multi-line code block text with its line breaks intact', async () => {
      const { findAllByRole } = render(
        <ConsoleMarkdownContent body={multiLineCodeBody} />,
      );
      const [button] = await findAllByRole('button', { name: 'Copy code' });
      await act(async () => {
        fireEvent.click(button);
      });
      expect(writeText).toHaveBeenCalledWith(multiLineCodeText);
    });

    it('copies only the text content of the code block without the control label', async () => {
      const { container, findAllByRole } = render(
        <ConsoleMarkdownContent body={multiLineCodeBody} />,
      );
      const [button] = await findAllByRole('button', { name: 'Copy code' });
      expect(container.textContent).toContain('Copy code');
      await act(async () => {
        fireEvent.click(button);
      });
      const codeElement = container.querySelector('pre > code');
      expect(codeElement?.textContent).toBe(multiLineCodeText);
      expect(writeText).toHaveBeenCalledWith(multiLineCodeText);
      expect(writeText).not.toHaveBeenCalledWith(
        expect.stringContaining('Copy code'),
      );
    });

    it('renders one copy control per code block and copies only that block', async () => {
      const { findAllByRole } = render(
        <ConsoleMarkdownContent body={twoCodeBlocksBody} />,
      );
      const buttons = await findAllByRole('button', { name: 'Copy code' });
      expect(buttons).toHaveLength(2);
      await act(async () => {
        fireEvent.click(buttons[0]);
      });
      expect(writeText).toHaveBeenNthCalledWith(1, 'const first = 1;\n');
      await act(async () => {
        fireEvent.click(buttons[1]);
      });
      expect(writeText).toHaveBeenNthCalledWith(2, 'npm run build\nnpm test\n');
    });

    it('leaves the mermaid diagram path without a code copy control', async () => {
      const { container, queryAllByRole } = render(
        <ConsoleMarkdownContent
          body={'intro\n\n```mermaid\ngraph TD; A-->B;\n```'}
        />,
      );
      await waitFor(() => {
        expect(
          container.querySelector('iframe.console-mermaid-frame'),
        ).not.toBeNull();
      });
      expect(queryAllByRole('button', { name: 'Copy code' })).toHaveLength(0);
    });
  });

  describe('inline code copy control', () => {
    const writeText = jest.fn(async () => {});

    beforeEach(() => {
      writeText.mockClear();
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });
    });

    it('copies the exact displayed text of a rendered inline code element', async () => {
      const { container, findAllByRole } = render(
        <ConsoleMarkdownContent body="See `foo` for details." />,
      );
      const buttons = await findAllByRole('button');
      expect(buttons).toHaveLength(1);
      expect(container.querySelector('code')?.textContent).toBe('foo');
      await act(async () => {
        fireEvent.click(buttons[0]);
      });
      expect(writeText).toHaveBeenCalledWith('foo');
    });

    it('leaves every other inline code element unchanged when one of several is clicked', async () => {
      const { container, findAllByRole } = render(
        <ConsoleMarkdownContent body="Compare `foo` and `bar`." />,
      );
      const buttons = await findAllByRole('button');
      expect(buttons).toHaveLength(2);
      const codeTextsBefore = Array.from(
        container.querySelectorAll('code'),
      ).map((element) => element.textContent);
      expect(codeTextsBefore).toEqual(['foo', 'bar']);

      await act(async () => {
        fireEvent.click(buttons[0]);
      });

      const codeTextsAfter = Array.from(container.querySelectorAll('code')).map(
        (element) => element.textContent,
      );
      expect(codeTextsAfter).toEqual(['foo', 'bar']);
      expect(writeText).toHaveBeenCalledWith('foo');
      expect(writeText).not.toHaveBeenCalledWith('bar');
    });

    it('leaves the copy-feedback state of every other inline code element unaffected when one of several is clicked (SC-008)', async () => {
      const { getByText, findByRole, findAllByRole } = render(
        <ConsoleMarkdownContent body="Compare `foo` and `bar`." />,
      );
      const buttons = await findAllByRole('button');
      expect(buttons).toHaveLength(2);
      const fooButton = await findByRole('button', { name: 'foo' });
      const barButtonBefore = await findByRole('button', { name: 'bar' });
      expect(barButtonBefore).toHaveTextContent('bar');

      await act(async () => {
        fireEvent.click(fooButton);
      });

      expect(
        await findByRole('button', { name: 'Code copied to clipboard' }),
      ).toHaveTextContent('foo');
      expect(getByText('Copied')).toBeInTheDocument();
      const barButtonAfter = await findByRole('button', { name: 'bar' });
      expect(barButtonAfter).toHaveTextContent('bar');
      expect(writeText).not.toHaveBeenCalledWith('bar');
    });

    it('renders only the fenced block copy control for a body with one fenced block and zero inline backtick spans', async () => {
      const { findAllByRole } = render(
        <ConsoleMarkdownContent body={multiLineCodeBody} />,
      );
      const buttons = await findAllByRole('button');
      expect(buttons).toHaveLength(1);
      const fencedBlockButtons = await findAllByRole('button', {
        name: 'Copy code',
      });
      expect(fencedBlockButtons).toHaveLength(1);
    });

    it('adds exactly one inline copy target alongside an unrelated fenced code block', async () => {
      const bodyWithFencedBlockAndInlineCode = [
        multiLineCodeBody,
        '',
        'See `foo` for details.',
      ].join('\n');
      const { findAllByRole } = render(
        <ConsoleMarkdownContent body={bodyWithFencedBlockAndInlineCode} />,
      );
      const allButtons = await findAllByRole('button');
      expect(allButtons).toHaveLength(2);
      const fencedBlockButtons = await findAllByRole('button', {
        name: 'Copy code',
      });
      expect(fencedBlockButtons).toHaveLength(1);
      const inlineCopyButtons = await findAllByRole('button', {
        name: 'foo',
      });
      expect(inlineCopyButtons).toHaveLength(1);
    });

    it('leaves the fenced code block copy control unchanged when an inline code span is also present', async () => {
      const bodyWithFencedBlockAndInlineCode = [
        multiLineCodeBody,
        '',
        'See `foo` for details.',
      ].join('\n');
      const { findByRole } = render(
        <ConsoleMarkdownContent body={bodyWithFencedBlockAndInlineCode} />,
      );
      const fencedButton = await findByRole('button', { name: 'Copy code' });
      expect(fencedButton).toHaveTextContent('Copy code');

      await act(async () => {
        fireEvent.click(fencedButton);
      });

      expect(writeText).toHaveBeenCalledWith(multiLineCodeText);
      expect(
        await findByRole('button', { name: 'Code copied to clipboard' }),
      ).toHaveTextContent('Copied');
    });
  });

  describe('task-list checkbox interactivity', () => {
    it('keeps rendered checkboxes disabled and fires no callback on click when onCheckboxToggle is not provided', () => {
      const { container } = render(
        <ConsoleMarkdownContent body={'- [ ] a\n- [x] b'} />,
      );
      const checkboxes = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes).toHaveLength(2);
      checkboxes.forEach((checkbox) => {
        expect(checkbox.disabled).toBe(true);
      });
      const checkedBefore = checkboxes.map((checkbox) => checkbox.checked);
      fireEvent.click(checkboxes[0]);
      fireEvent.click(checkboxes[1]);
      const checkedAfter = checkboxes.map((checkbox) => checkbox.checked);
      expect(checkedAfter).toEqual(checkedBefore);
    });

    it('removes the disabled attribute from rendered checkboxes when onCheckboxToggle is provided', async () => {
      const onCheckboxToggle = jest.fn();
      const { container } = render(
        <ConsoleMarkdownContent
          body={'- [ ] a\n- [x] b'}
          onCheckboxToggle={onCheckboxToggle}
        />,
      );
      await waitFor(() => {
        expect(
          container.querySelectorAll('input[type="checkbox"]').length,
        ).toBe(2);
      });
      const checkboxes = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      checkboxes.forEach((checkbox) => {
        expect(checkbox.disabled).toBe(false);
      });
    });

    it('calls onCheckboxToggle exactly once with the clicked checkbox index and the checked state after the click', async () => {
      const onCheckboxToggle = jest.fn();
      const { container } = render(
        <ConsoleMarkdownContent
          body={'- [ ] a\n- [x] b'}
          onCheckboxToggle={onCheckboxToggle}
        />,
      );
      await waitFor(() => {
        expect(
          container.querySelectorAll('input[type="checkbox"]').length,
        ).toBe(2);
      });
      const secondCheckbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="1"]',
      );
      expect(secondCheckbox).not.toBeNull();
      fireEvent.click(secondCheckbox as HTMLInputElement);
      expect(onCheckboxToggle).toHaveBeenCalledTimes(1);
      expect(onCheckboxToggle).toHaveBeenCalledWith(1, false);
    });

    it('calls onCheckboxToggle with checked=true when clicking an initially-unchecked checkbox', async () => {
      const onCheckboxToggle = jest.fn();
      const { container } = render(
        <ConsoleMarkdownContent
          body={'- [ ] a\n- [x] b'}
          onCheckboxToggle={onCheckboxToggle}
        />,
      );
      await waitFor(() => {
        expect(
          container.querySelectorAll('input[type="checkbox"]').length,
        ).toBe(2);
      });
      const firstCheckbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="0"]',
      );
      expect(firstCheckbox).not.toBeNull();
      fireEvent.click(firstCheckbox as HTMLInputElement);
      expect(onCheckboxToggle).toHaveBeenCalledTimes(1);
      expect(onCheckboxToggle).toHaveBeenCalledWith(0, true);
    });
  });

  it('keeps reference links as plain anchors when no renderer is provided', () => {
    const { container } = render(
      <ConsoleMarkdownContent
        body={'See https://github.com/octo/repo/pull/7 now.'}
      />,
    );
    const anchor = container.querySelector('a[href]');
    expect(anchor?.getAttribute('href')).toBe(
      'https://github.com/octo/repo/pull/7',
    );
    expect(
      container.querySelector('.console-markdown-reference-host'),
    ).toBeNull();
  });

  it('forwards the mermaid frame source to the diagram', async () => {
    const { container } = render(
      <ConsoleMarkdownContent
        body={'```mermaid\ngraph TD; A-->B;\n```'}
        mermaidFrameSource="data:text/html,mock"
      />,
    );
    await waitFor(() => {
      expect(
        container
          .querySelector('iframe.console-mermaid-frame')
          ?.getAttribute('src'),
      ).toBe('data:text/html,mock');
    });
  });
});

describe('ConsoleMarkdownContent deferRendering', () => {
  const headingBody = '# Deferred heading';

  it('leaves the first commit without the body when deferRendering is set', () => {
    expect(
      renderToStaticMarkup(
        <ConsoleMarkdownContent body={headingBody} deferRendering />,
      ),
    ).toBe('<div class="console-markdown-view"></div>');
  });

  it('renders the body after the first commit when deferRendering is set', async () => {
    const { findByRole } = render(
      <ConsoleMarkdownContent body={headingBody} deferRendering />,
    );

    expect(
      await findByRole('heading', { name: 'Deferred heading' }),
    ).toBeInTheDocument();
  });
});
