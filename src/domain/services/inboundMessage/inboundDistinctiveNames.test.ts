import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  INBOUND_DISTINCTIVE_NAMES_MAX_PER_MESSAGE,
  buildInboundDistinctiveNamesPrompt,
  parseInboundDistinctiveNames,
} from './inboundDistinctiveNames';

const message = (
  subject: string,
  body: string,
  channel: InboundMessage['channel'] = 'chat',
): InboundMessage => ({
  messageId: 'm1',
  channel,
  conversationId: 'dm/example',
  senderAddress: 'chat:1',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:00:00Z',
  subject,
  body,
  labelIds: [],
  isSentByMailbox: false,
});

describe('inbound distinctive names', () => {
  describe('voicemail call notice', () => {
    const footer =
      '\n--------------------\n上記はスマート留守電によって音声を自動認識したものです。\n2026/12/25 17:31';
    const callNotice = (transcript: string) =>
      message(
        '(09090458685)さんから留守電メッセージ(17:31)',
        `${transcript}\n09090458685${footer}`,
        'gmail',
      );

    it('tells the extractor to drop a greeting word written before the name and to output the name without it', () => {
      const prompt = buildInboundDistinctiveNamesPrompt(
        callNotice('Hello, this is Sample Shop North calling back.'),
      );

      expect(prompt).toContain(
        'When a greeting or other filler word is written right before a name, also output the name without that word.',
      );
    });

    it('tells the extractor to output the shop name and the branch name separately as well', () => {
      const prompt = buildInboundDistinctiveNamesPrompt(
        callNotice('Sample Shop North branch calling back.'),
      );

      expect(prompt).toContain(
        'When a shop or organization is named with its branch, also output the shop name alone and the branch name alone.',
      );
    });

    it('tells the extractor to skip the recipient named as the addressee of the message', () => {
      const prompt = buildInboundDistinctiveNamesPrompt(
        callNotice('Please send it to Sample Recipient Office, thank you.'),
      );

      expect(prompt).toContain(
        'Do not output the name of the person or company the caller addresses the message to, or the name of the person who took the call.',
      );
      expect(prompt).toContain(
        'Output only the name the caller gives as their own affiliation and the proper name of the subject matter, such as a named shop, building, service or program.',
      );
    });

    it('tells the extractor that a common noun for goods or work is not a name even when it is the subject of the call', () => {
      const prompt = buildInboundDistinctiveNamesPrompt(
        callNotice(
          'Calling about the display, the delivery will be next week.',
        ),
      );

      expect(prompt).toContain(
        'A common noun for a kind of goods or work, such as display, delivery or estimate in any language, is not a name even when it is the subject of the call.',
      );
      expect(prompt).not.toContain(
        'Output only the name the caller gives as their own affiliation and the name of the subject matter.',
      );
    });

    it('does not pass the service footer to the name extraction prompt', () => {
      const prompt = buildInboundDistinctiveNamesPrompt(
        callNotice('Sample Cleaning Shop needs a callback.'),
      );

      expect(prompt).toContain('Sample Cleaning Shop needs a callback.');
      expect(prompt).not.toContain('スマート留守電');
      expect(prompt).not.toContain('---');
    });

    it('asks for the combined shop and branch name in the prompt', () => {
      const prompt = buildInboundDistinctiveNamesPrompt(
        callNotice('Sample Cleaning Shop North branch needs a callback.'),
      );

      expect(prompt).toContain('also output that combined name as one name');
    });

    it('rejects a name that occurs only in the service footer', () => {
      expect(
        parseInboundDistinctiveNames(
          JSON.stringify({ names: ['スマート留守電'] }),
          callNotice('Caller said Sample Cleaning Shop needs a callback.'),
        ),
      ).toEqual([]);
    });

    it('accepts the combined shop and branch name when the transcript splits it', () => {
      expect(
        parseInboundDistinctiveNames(
          JSON.stringify({
            names: ['Sample Cleaning Shop North', 'Sample Cleaning Shop'],
          }),
          callNotice(
            'Caller said Sample Cleaning\nShop North needs a callback.',
          ),
        ),
      ).toEqual(['Sample Cleaning Shop North', 'Sample Cleaning Shop']);
    });
  });

  it.each([
    {
      name: 'call notice accepts a transcript name split by a newline',
      channel: 'gmail' as const,
      subject: '着信 090-0000-0000',
      body: 'Caller said Sample Cleaning Store\nNorth needs a callback.',
      expected: ['Sample Cleaning Store North'],
    },
    {
      name: 'chat keeps rejecting a name whose spacing differs from the message',
      channel: 'chat' as const,
      subject: 'Chat update',
      body: 'Caller said Sample Cleaning Store\nNorth needs a callback.',
      expected: [],
    },
  ])('$name', ({ channel, subject, body, expected }) => {
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({ names: ['Sample Cleaning Store North'] }),
        message(subject, body, channel),
      ),
    ).toEqual(expected);
  });

  it.each([
    ['lowercase', 'name: surveyprotokey', ['surveyprotokey']],
    ['all-caps', 'product: ACMELEDGER', ['ACMELEDGER']],
    ['CamelCase', 'Project: AcmeLedger', ['AcmeLedger']],
    ['Japanese', 'プロジェクト: サンプル台帳', ['サンプル台帳']],
    ['unlabeled', 'Please investigate AcmeLedger today', ['AcmeLedger']],
  ])('keeps %s names written in the message', (_label, body, expected) => {
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({ names: expected }),
        message('', body),
      ),
    ).toEqual(expected);
  });

  it('keeps only names occurring in subject or body and removes duplicate names ignoring case', () => {
    const result = parseInboundDistinctiveNames(
      JSON.stringify({
        names: ['AcmeLedger', 'acmeledger', 'NotPresent', 'ACMELEDGER'],
      }),
      message('AcmeLedger status', 'The project is ready'),
    );

    expect(result).toEqual(['AcmeLedger']);
  });

  it('removes quotes and backslashes before applying the minimum length', () => {
    const result = parseInboundDistinctiveNames(
      JSON.stringify({ names: ['  "AcmeLedger"  ', '\\AcmeLedger\\'] }),
      message('', 'AcmeLedger'),
    );

    expect(result).toEqual(['  "AcmeLedger"  ']);
  });

  it('caps extracted names at the contract limit', () => {
    const names = [
      'AlphaName',
      'BravoName',
      'CharlieName',
      'DeltaName',
      'EchoName',
      'FoxtrotName',
    ];
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({ names }),
        message('', names.join(' ')),
      ),
    ).toHaveLength(INBOUND_DISTINCTIVE_NAMES_MAX_PER_MESSAGE);
  });

  it('rejects malformed JSON and a payload without a names array', () => {
    expect(() =>
      parseInboundDistinctiveNames('not json', message('', 'AcmeLedger')),
    ).toThrow(Error);
    expect(() =>
      parseInboundDistinctiveNames('{}', message('', 'AcmeLedger')),
    ).toThrow(Error);
    expect(
      parseInboundDistinctiveNames('{"names":[]}', message('', 'AcmeLedger')),
    ).toEqual([]);
  });

  it('asks for verbatim product, project, service-specific and key names without general words, brands, or people', () => {
    const prompt = buildInboundDistinctiveNamesPrompt(
      message('AcmeLedger update', 'Key: ledgerToken'),
    );

    expect(prompt).toContain('{"names": string[]}');
    expect(prompt).toContain('verbatim');
    expect(prompt).toContain('product');
    expect(prompt).toContain('project');
    expect(prompt).toContain('service-specific');
    expect(prompt).toContain('key');
    expect(prompt).toContain('never general words');
    expect(prompt).toContain('common platform or vendor brands');
    expect(prompt).toContain('person names');
  });

  it('asks for distinctive terms from a meeting name only', () => {
    const prompt = buildInboundDistinctiveNamesPrompt(
      message(
        "Notes: 'Atlas migration sync' 23 Dec 2026",
        'body terms',
        'gmail',
      ),
    );

    expect(prompt).toMatch(/meeting name/i);
    expect(prompt).toContain('Atlas migration sync');
    expect(prompt).toMatch(/never return general meeting words/i);
  });

  it('preserves the model raw name for a non-notice chat message', () => {
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({ names: ['  "AcmeLedger"  '] }),
        message('AcmeLedger status', 'The project is ready'),
      ),
    ).toEqual(['  "AcmeLedger"  ']);
  });

  it('keeps only distinctive terms that occur in the meeting name', () => {
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({ names: ['Atlas', 'sync', 'unrelated'] }),
        message(
          "Notes: 'Atlas migration sync' 23 Dec 2026",
          'body terms',
          'gmail',
        ),
      ),
    ).toEqual(['Atlas migration sync', 'Atlas']);
  });

  it('drops Japanese general meeting words from a synthetic meeting name', () => {
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({ names: ['定例', 'Orion', 'planning'] }),
        message(
          "Notes: '定例 Orion planning' 23 Dec 2026",
          'body terms',
          'gmail',
        ),
      ),
    ).toEqual(['定例 Orion planning', 'Orion', 'planning']);
  });

  it('keeps two-character meeting terms, dedupes case-insensitively, and caps at five', () => {
    expect(
      parseInboundDistinctiveNames(
        JSON.stringify({
          names: ['QX', 'qx', 'VN', 'HR', 'AB', 'CD', 'EF', 'GH'],
        }),
        message("Notes: 'QX& VN HR AB CD EF GH' 23 Dec 2026", '', 'gmail'),
      ),
    ).toEqual(['QX& VN HR AB CD EF GH', 'QX', 'VN', 'HR', 'AB']);
  });

  it.each([
    [
      'Japanese general words without separators',
      '定例打合せ',
      ['定例打合せ', '定例', '打合せ'],
      [],
    ],
    [
      'Japanese general words with the particle の',
      '定例の打合せ',
      ['定例の打合せ', '定例', '打合せ'],
      [],
    ],
    [
      'Japanese general words with a separator',
      '週次ミーティング',
      ['週次ミーティング', '週次', 'ミーティング'],
      [],
    ],
    [
      'English general words without separators',
      'weeklysync',
      ['weeklysync', 'weekly', 'sync'],
      [],
    ],
    [
      'English general words with separators',
      'Weekly Sync Meeting',
      ['Weekly Sync Meeting', 'weekly', 'sync', 'meeting'],
      [],
    ],
    [
      'a distinctive Japanese prefix',
      '採用定例',
      ['採用定例', '採用', '定例'],
      ['採用定例', '採用'],
    ],
    ['a distinctive English term', 'Preview', ['Preview'], ['Preview']],
    [
      'a distinctive Japanese suffix',
      'QX定例',
      ['QX定例', 'QX', '定例'],
      ['QX定例', 'QX'],
    ],
    [
      'distinctive terms separated by punctuation',
      'QX& VN',
      ['QX& VN', 'QX', 'VN'],
      ['QX& VN', 'QX', 'VN'],
    ],
    [
      'a chat message',
      'weeklysync',
      ['weeklysync', 'weekly', 'sync'],
      ['weeklysync', 'weekly', 'sync'],
      'chat',
    ],
  ])(
    'applies the general meeting term criterion to %s',
    (...[_label, meetingName, names, expected, channel]) => {
      expect(
        parseInboundDistinctiveNames(
          JSON.stringify({ names }),
          message(
            channel === 'chat' ? meetingName : `Notes: '${meetingName}'`,
            '',
            channel === 'chat' ? 'chat' : 'gmail',
          ),
        ),
      ).toEqual(expected);
    },
  );
});
