// A notice that names an item by a URL ending in a numeric identifier, such as
// a listing page, is the same event as an earlier notice naming the same item.
const ITEM_URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/g;
const NUMERIC_ITEM_PATH_PATTERN = /\/\d{4,}\/?$/;

export const inboundSameItemKeysOf = (text: string): string[] => {
  const keys = new Set<string>();
  for (const match of text.matchAll(ITEM_URL_PATTERN)) {
    const withoutQuery = match[0].replace(/[?#].*$/, '');
    if (NUMERIC_ITEM_PATH_PATTERN.test(withoutQuery))
      keys.add(withoutQuery.replace(/\/$/, ''));
  }
  return [...keys];
};
