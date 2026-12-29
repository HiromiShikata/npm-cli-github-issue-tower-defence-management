import type { Meta, StoryObj } from '@storybook/react-vite';
import { buildImageProxyUrl } from '../../lib/imageProxy';
import {
  consoleCodeFenceBodyFixture,
  consoleMarkdownBodyFixture,
  consoleMarkdownImageBodyFixture,
  consoleMarkdownReferenceBodyFixture,
  consoleMermaidBodyFixture,
  consoleReferenceStatesFixture,
} from '../../testing/fixtures';
import { MERMAID_FRAME_MOCK_SOURCE } from '../../testing/mermaidFrameMock';
import { ConsoleMarkdownContent } from './ConsoleMarkdownContent';
import { ConsoleReferenceLink } from './ConsoleReferenceLink';

const meta: Meta<typeof ConsoleMarkdownContent> = {
  title: 'Console/ConsoleMarkdownContent',
  component: ConsoleMarkdownContent,
};

export default meta;

type Story = StoryObj<typeof ConsoleMarkdownContent>;

export const RichMarkdown: Story = {
  args: { body: consoleMarkdownBodyFixture },
};

export const WithMermaidFence: Story = {
  args: {
    body: consoleMermaidBodyFixture,
    mermaidFrameSource: MERMAID_FRAME_MOCK_SOURCE,
  },
};

export const WithCodeFence: Story = {
  args: { body: consoleCodeFenceBodyFixture },
};

export const WithDiffCodeBlocks: Story = {
  args: {
    body: [
      '- Sample item with an indented diff inside the list item',
      '  ```diff',
      '  -sample removed line one',
      '  -sample removed line two',
      '  +sample added line one',
      '   sample unchanged line',
      '  ```',
      '',
      'Top level diff:',
      '',
      '```diff',
      '-sample top level removed line',
      '+sample top level added line',
      ' sample context line',
      '```',
    ].join('\n'),
  },
};

export const WithInlineCodeCopy: Story = {
  args: { body: consoleMarkdownBodyFixture },
};

export const WithProxiedGitHubImages: Story = {
  args: {
    body: consoleMarkdownImageBodyFixture,
    buildImageProxyUrl: (src) =>
      buildImageProxyUrl(
        src,
        'https://github.com/example-owner/example-repo/issues/1',
      ),
  },
};

export const WithDecoratedReferenceLinks: Story = {
  args: {
    body: consoleMarkdownReferenceBodyFixture,
    renderReferenceLink: (href, fallbackText) => (
      <ConsoleReferenceLink
        href={href}
        fallbackText={fallbackText}
        state={consoleReferenceStatesFixture[href] ?? null}
      />
    ),
  },
};

export const Empty: Story = {
  args: { body: '' },
};
