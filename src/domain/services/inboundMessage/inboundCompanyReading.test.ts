import {
  buildInboundCompanyReadingPrompt,
  buildInboundCompanyNameShortlistPrompt,
  companyReadingKeyOf,
  corporateNameCoreOf,
  corporateNameCoresInTextOf,
  corporateNamesInTextOf,
  parseInboundCompanyReadings,
  parseInboundCompanyNameShortlist,
} from './inboundCompanyReading';

describe('companyReadingKeyOf', () => {
  it.each([
    ['ミホンテッコー', 'ミホンテッコオ'],
    ['ミホンテッコウ', 'ミホンテッコオ'],
    ['みほんてっこう', 'ミホンテッコオ'],
    ['トーキョー', 'トオキョオ'],
    ['トウキョウ', 'トオキョオ'],
    ['ミホンテッコ', 'ミホンテッコ'],
    ['ケイエス', 'ケエエス'],
    ['ケエエス', 'ケエエス'],
  ])('reads %s as the key %s', (reading, expected) => {
    expect(companyReadingKeyOf(reading)).toBe(expected);
  });
});

describe('corporateNameCoreOf', () => {
  it.each([
    ['株式会社見本鉄工', '見本鉄工'],
    ['見本鉄工株式会社', '見本鉄工'],
    ['(株)見本鉄工', '見本鉄工'],
    ['有限会社 見本 鉄工', '見本鉄工'],
  ])('keeps only the name core of %s', (name, expected) => {
    expect(corporateNameCoreOf(name)).toBe(expected);
  });
});

describe('corporateNamesInTextOf and corporateNameCoresInTextOf', () => {
  it.each([
    {
      text: 'お世話になります株式会社テストアルファの佐藤と申します',
      expectedCores: ['テストアルファ'],
    },
    {
      text: 'テストベータ株式会社の担当です',
      expectedCores: ['テストベータ'],
    },
    {
      text: '株式会社テストガンマ様へ',
      expectedCores: ['テストガンマ'],
    },
  ])('extracts the company core from $text', ({ text, expectedCores }) => {
    expect(corporateNameCoresInTextOf(text)).toEqual(expectedCores);
  });

  it('finds company names written in front of or behind the legal form', () => {
    const text =
      '【依頼】株式会社見本鉄工 見積もりの件 / 架空商事株式会社様より';
    expect(corporateNamesInTextOf(text)).toEqual([
      '株式会社見本鉄工',
      '架空商事株式会社',
    ]);
    expect(corporateNameCoresInTextOf(text)).toEqual(['見本鉄工', '架空商事']);
  });

  it('stops a company name before the words that follow it in a sentence', () => {
    expect(
      corporateNamesInTextOf(
        '株式会社ミホンテッコー様より、折り返しのご依頼です。',
      ),
    ).toEqual(['株式会社ミホンテッコー']);
  });

  it('returns nothing when the text carries no legal form', () => {
    expect(corporateNamesInTextOf('見積もりの件')).toEqual([]);
    expect(corporateNameCoresInTextOf('見積もりの件')).toEqual([]);
  });
});

describe('buildInboundCompanyReadingPrompt and parseInboundCompanyReadings', () => {
  it('asks for every plausible katakana reading and returns all readings per requested name', () => {
    const prompt = buildInboundCompanyReadingPrompt(['見本鉄工', '架空商事']);
    expect(prompt).toContain('katakana reading');
    expect(prompt).toContain('every plausible reading');
    expect(prompt).toContain('見本鉄工');
    const readings = parseInboundCompanyReadings(
      JSON.stringify({
        readings: [
          { name: '見本鉄工', reading: 'ミホンテッコウ' },
          { name: '見本鉄工', reading: 'ミホンテッコー' },
          { name: '別の名前', reading: 'ベツ' },
        ],
      }),
      ['見本鉄工', '架空商事'],
    );
    expect([...readings.entries()]).toEqual([
      ['見本鉄工', ['ミホンテッコウ', 'ミホンテッコー']],
    ]);
  });

  it.each([
    {
      name: '架空',
      reading: 'カクウ / カソラ',
      expectedReadings: ['カクウ', 'カソラ'],
    },
    {
      name: '架空商事',
      reading: 'かくう、カクソラ, カクウ',
      expectedReadings: ['カクウ', 'カクソラ'],
    },
    {
      name: '架空製作所',
      reading: 'カク・ウ／カクサク／invalid',
      expectedReadings: ['カク・ウ', 'カクサク'],
    },
  ])(
    'splits plausible readings in one answer for $name',
    ({ name, reading, expectedReadings }) => {
      const readings = parseInboundCompanyReadings(
        JSON.stringify({ readings: [{ name, reading }] }),
        [name],
      );

      expect([...readings.entries()]).toEqual([[name, expectedReadings]]);
    },
  );

  it('throws when the reading answer is not JSON', () => {
    expect(() => parseInboundCompanyReadings('not json', ['見本鉄工'])).toThrow(
      'Company reading returned invalid JSON',
    );
  });
});

describe('buildInboundCompanyNameShortlistPrompt and parseInboundCompanyNameShortlist', () => {
  it('asks which candidate names can sound like one of the transcript names', () => {
    const prompt = buildInboundCompanyNameShortlistPrompt(
      ['株式会社ミホンテッコー'],
      ['見本鉄工', '架空商事'],
    );
    expect(prompt).toContain('株式会社ミホンテッコー');
    expect(prompt).toContain('見本鉄工');
    expect(prompt).toContain('架空商事');
    expect(prompt).toContain('{"names": ["..."]}');
  });

  it('extracts only requested candidate names from JSON surrounded by text', () => {
    expect(
      parseInboundCompanyNameShortlist(
        'Result:\n{"names":["見本鉄工","別の名前"]}\nEnd',
        ['見本鉄工', '架空商事'],
      ),
    ).toEqual(['見本鉄工']);
  });

  it('throws when the shortlist answer is not parseable JSON', () => {
    expect(() =>
      parseInboundCompanyNameShortlist('not json', ['見本鉄工']),
    ).toThrow();
  });
});
