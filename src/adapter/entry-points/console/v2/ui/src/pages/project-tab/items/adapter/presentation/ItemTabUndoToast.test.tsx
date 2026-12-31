import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ItemTabUndoToast } from './ItemTabUndoToast';

describe('ItemTabUndoToast', () => {
  it('renders the message, countdown, undo, and dismiss controls', () => {
    const markup = renderToStaticMarkup(
      <ItemTabUndoToast
        message="ok → Awaiting Workspace — PR example/project-a#42"
        remainingSeconds={4}
        onUndo={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(markup).toContain('ok → Awaiting Workspace');
    expect(markup).toContain('4');
    expect(markup).toContain('Undo');
    expect(markup).toContain('aria-label="Dismiss"');
  });
});
