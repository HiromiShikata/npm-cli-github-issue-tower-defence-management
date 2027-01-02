import { describe, expect, it } from 'vitest';
import { replaceEmojiShortcodes } from './ProjectItemEmoji';

describe('replaceEmojiShortcodes', () => {
  it('replaces each known shortcode with its emoji and keeps every other text', () => {
    const cases: Array<{ input: string; expected: string }> = [
      { input: ':+1:', expected: '👍' },
      { input: 'done :tada: and :rocket:', expected: 'done 🎉 and 🚀' },
      { input: ':no_such_name:', expected: ':no_such_name:' },
      { input: ':constructor:', expected: ':constructor:' },
      { input: 'a:b and c:d', expected: 'a:b and c:d' },
      { input: 'plain text', expected: 'plain text' },
      { input: '', expected: '' },
    ];
    for (const { input, expected } of cases) {
      expect(replaceEmojiShortcodes(input)).toBe(expected);
    }
  });
});
