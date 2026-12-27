const ITEM_URL_PATTERN = /https?:\/\/[^\s<>"')\]\u0080-\uFFFF]+/g;
const NUMERIC_ITEM_PATH_PATTERN = /\/\d{4,}\/?$/;

export const inboundSameItemKeysOf = (text: string): string[] => {
  const keys = new Set<string>();
  for (const match of text.matchAll(ITEM_URL_PATTERN)) {
    const withoutQuery = match[0]
      .replace(/[?#].*$/, '')
      .replace(/[.,;:!?。、．，；：！？]+$/, '');
    if (NUMERIC_ITEM_PATH_PATTERN.test(withoutQuery))
      keys.add(withoutQuery.replace(/\/$/, ''));
  }
  return [...keys];
};
