import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemMermaidDiagram } from './ProjectItemMermaidDiagram';

const meta = {
  title: 'ProjectItemDetail/ProjectItemMermaidDiagram',
  component: ProjectItemMermaidDiagram,
} satisfies Meta<typeof ProjectItemMermaidDiagram>;

export default meta;

type Story = StoryObj<typeof meta>;

const mockFramePath = `data:text/html,${encodeURIComponent(`
  <!doctype html>
  <html><body><script>
    window.addEventListener('message', (event) => {
      if (event.data?.type !== 'render') return;
      const pre = document.createElement('pre');
      pre.textContent = event.data.code;
      document.body.replaceChildren(pre);
      window.parent.postMessage({ type: 'size', requestId: event.data.requestId, height: 160 }, '*');
    });
  </script></body></html>
`)}`;

export const Flowchart: Story = {
  args: {
    code: 'graph TD\n  A["Start"] --> B["Done"]',
    framePath: mockFramePath,
  },
};
