import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Heading } from './Heading';

describe('Heading', () => {
  it('renders its children as an h1 heading', () => {
    const markup = renderToStaticMarkup(
      createElement(Heading, null, 'TDPM Console V2'),
    );

    expect(markup.startsWith('<h1')).toBe(true);
    expect(markup).toContain('TDPM Console V2');
  });
});
