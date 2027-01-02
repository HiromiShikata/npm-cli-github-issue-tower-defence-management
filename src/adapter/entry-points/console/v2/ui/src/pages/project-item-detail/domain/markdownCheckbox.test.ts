import { describe, expect, it } from 'vitest';
import {
  countMarkdownCheckboxes,
  isMarkdownCheckboxChecked,
  toggleMarkdownCheckbox,
} from './markdownCheckbox';

describe('countMarkdownCheckboxes', () => {
  it('counts every checkbox item in source order, including nested items', () => {
    const source = [
      '- [ ] first',
      '  - [x] nested under first',
      '* [X] star bullet',
      '+ [ ] plus bullet',
      '1. [ ] ordered with a dot',
      '2) [ ] ordered with a parenthesis',
    ].join('\n');

    expect(countMarkdownCheckboxes(source)).toBe(6);
  });

  it('does not count a checkbox inside a backtick fence or a tilde fence', () => {
    const source = [
      '- [ ] counted',
      '```md',
      '- [ ] inside a backtick fence',
      '```',
      '~~~',
      '- [ ] inside a tilde fence',
      '~~~',
      '  ```',
      '  - [ ] inside an indented fence',
      '  ```',
      '- [ ] counted again',
    ].join('\n');

    expect(countMarkdownCheckboxes(source)).toBe(2);
  });

  it('does not count checkboxes that are not list items', () => {
    const source = [
      '[ ] a paragraph line',
      '> - [ ] inside a blockquote',
      '| - [ ] | table cell |',
      '-[ ] no space after the bullet',
    ].join('\n');

    expect(countMarkdownCheckboxes(source)).toBe(0);
  });

  it('counts a checkbox line that ends with a carriage return', () => {
    expect(countMarkdownCheckboxes('- [ ] one\r\n- [x] two\r\n')).toBe(2);
  });
});

describe('isMarkdownCheckboxChecked', () => {
  it('reads the state of the checkbox at the given index', () => {
    const source = '- [ ] open\n- [x] done\n- [X] also done';

    expect(isMarkdownCheckboxChecked(source, 0)).toBe(false);
    expect(isMarkdownCheckboxChecked(source, 1)).toBe(true);
    expect(isMarkdownCheckboxChecked(source, 2)).toBe(true);
  });

  it('throws when the index is outside the checkboxes', () => {
    expect(() => isMarkdownCheckboxChecked('- [ ] only', 1)).toThrow();
    expect(() => isMarkdownCheckboxChecked('- [ ] only', -1)).toThrow();
    expect(() => isMarkdownCheckboxChecked('- [ ] only', 0.5)).toThrow();
  });
});

describe('toggleMarkdownCheckbox', () => {
  it('checks an open checkbox and unchecks a checked one, keeping every other line', () => {
    const source = '# Title\n\n- [ ] first\n- [x] second\nText after.';

    expect(toggleMarkdownCheckbox(source, 0)).toBe(
      '# Title\n\n- [x] first\n- [x] second\nText after.',
    );
    expect(toggleMarkdownCheckbox(source, 1)).toBe(
      '# Title\n\n- [ ] first\n- [ ] second\nText after.',
    );
  });

  it('toggles a nested checkbox by its position in source order', () => {
    const source = '- [ ] parent\n  - [ ] child\n- [ ] sibling';

    expect(toggleMarkdownCheckbox(source, 1)).toBe(
      '- [ ] parent\n  - [x] child\n- [ ] sibling',
    );
  });

  it('toggles an ordered checkbox written with a parenthesis', () => {
    expect(toggleMarkdownCheckbox('1) [ ] step', 0)).toBe('1) [x] step');
  });

  it('never toggles a checkbox inside a code block, and the index skips it', () => {
    const source = [
      '```',
      '- [ ] fenced, not a checkbox',
      '```',
      '- [ ] real checkbox',
    ].join('\n');

    expect(toggleMarkdownCheckbox(source, 0)).toBe(
      [
        '```',
        '- [ ] fenced, not a checkbox',
        '```',
        '- [x] real checkbox',
      ].join('\n'),
    );
    expect(() => toggleMarkdownCheckbox(source, 1)).toThrow();
  });

  it('keeps a carriage return at the end of the toggled line', () => {
    expect(toggleMarkdownCheckbox('- [ ] one\r\n- [ ] two\r\n', 1)).toBe(
      '- [ ] one\r\n- [x] two\r\n',
    );
  });

  it('throws when the index is outside the checkboxes', () => {
    expect(() => toggleMarkdownCheckbox('- [ ] only', 1)).toThrow();
    expect(() => toggleMarkdownCheckbox('no checkbox', 0)).toThrow();
  });

  it('toggles several checkboxes one after another on the previous result', () => {
    const once = toggleMarkdownCheckbox('- [ ] a\n- [ ] b', 0);
    const twice = toggleMarkdownCheckbox(once, 1);

    expect(twice).toBe('- [x] a\n- [x] b');
  });
});
