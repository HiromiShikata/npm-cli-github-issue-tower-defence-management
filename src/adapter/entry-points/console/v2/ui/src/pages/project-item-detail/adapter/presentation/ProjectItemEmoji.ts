import { nameToEmoji } from 'gemoji';

const EMOJI_SHORTCODE_PATTERN = /:([a-z0-9_+-]+):/g;

export const replaceEmojiShortcodes = (text: string): string =>
  text.replace(EMOJI_SHORTCODE_PATTERN, (shortcode: string, name: string) =>
    Object.hasOwn(nameToEmoji, name) ? nameToEmoji[name] : shortcode,
  );
