import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemMermaidDiagram } from './ProjectItemMermaidDiagram';

const meta = {
  title: 'ProjectItemDetail/ProjectItemMermaidDiagram',
  component: ProjectItemMermaidDiagram,
} satisfies Meta<typeof ProjectItemMermaidDiagram>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Flowchart: Story = {
  args: {
    code: 'graph TD\n  A["Start"] --> B["Done"]',
  },
};
