import { inboundSameItemKeysOf } from './inboundSameItem';

describe('inboundSameItemKeysOf', () => {
  it('returns the item URL with a numeric identifier, without the closing angle bracket', () => {
    expect(
      inboundSameItemKeysOf(
        'Listing: https://shop.example.com/items/104517>\nMore text',
      ),
    ).toEqual(['https://shop.example.com/items/104517']);
  });

  it('drops the query string and fragment before comparing', () => {
    expect(
      inboundSameItemKeysOf(
        'https://shop.example.com/items/1234?utm_source=mail#top',
      ),
    ).toEqual(['https://shop.example.com/items/1234']);
  });

  it('ignores URLs without a numeric identifier, such as a footer or a query-only link', () => {
    expect(
      inboundSameItemKeysOf(
        'https://shop.example.com/items/?utm_source=mail https://shop.example.com/user/login https://shop.example.com/',
      ),
    ).toEqual([]);
  });

  it('returns each item URL once', () => {
    expect(
      inboundSameItemKeysOf(
        'https://shop.example.com/items/104517 and again https://shop.example.com/items/104517',
      ),
    ).toEqual(['https://shop.example.com/items/104517']);
  });

  it.each([
    [';', 'https://shop.example.com/items/104517;'],
    ['.', 'https://shop.example.com/items/104517.'],
    [',', 'https://shop.example.com/items/104517,'],
    ['。', 'https://shop.example.com/items/104517。'],
    ['Japanese text', 'https://shop.example.com/items/104517続報'],
  ])('returns the bare item URL when followed by %s', (_name, text) => {
    expect(inboundSameItemKeysOf(text)).toEqual([
      'https://shop.example.com/items/104517',
    ]);
  });
});
