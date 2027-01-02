import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemMarkdown } from './ProjectItemMarkdown';

const meta = {
  title: 'ProjectItemDetail/ProjectItemMarkdown',
  component: ProjectItemMarkdown,
} satisfies Meta<typeof ProjectItemMarkdown>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    body: [
      '## Plan',
      '',
      '- [x] Read the design',
      '  - Nested item',
      '- [ ] Write the tests',
      '',
      '```ts',
      'const total = 1 + 2;',
      '```',
      '',
      '```mermaid',
      'graph TD',
      '  A["Start"] --> B["Done"]',
      '```',
    ].join('\n'),
  },
};

export const BodyParts: Story = {
  args: {
    body: [
      'Fictional note with a shortcode :rocket: and :+1:.',
      '',
      'See #12 and example-org/sample-repo#34 for the fictional work.',
      '',
      '![Fictional chart](https://example.com/chart.png)',
      '',
      '[Fictional link](https://example.com/page)',
    ].join('\n'),
  },
};

export const Comment: Story = {
  args: {
    body: 'A short comment with a [link](https://example.com).',
    variant: 'comment',
  },
};
