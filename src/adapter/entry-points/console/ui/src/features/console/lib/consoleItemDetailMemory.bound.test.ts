import {
  readConsoleItemDetailMemory,
  seedConsoleItemDetailMemory,
} from './consoleItemDetailMemory';

describe('console item detail memory', () => {
  it('keeps recently read markdown sources when the bounded store evicts older items', () => {
    const itemUrls = Array.from(
      { length: 201 },
      (_, index) => `https://github.com/example/repository/issues/${index}`,
    );
    itemUrls.forEach((itemUrl) => {
      seedConsoleItemDetailMemory(itemUrl, itemUrl, []);
    });
    const recentlyReadUrl = itemUrls[1];
    const newestUrl = itemUrls[200];
    expect(readConsoleItemDetailMemory(recentlyReadUrl)?.body).toBe(
      recentlyReadUrl,
    );
    seedConsoleItemDetailMemory(
      'https://github.com/example/repository/issues/202',
      'https://github.com/example/repository/issues/202',
      [],
    );
    expect(readConsoleItemDetailMemory(recentlyReadUrl)?.body).toBe(
      recentlyReadUrl,
    );
    expect(readConsoleItemDetailMemory(newestUrl)?.body).toBe(newestUrl);
    expect(readConsoleItemDetailMemory(itemUrls[0])).toBeUndefined();
  });
});
