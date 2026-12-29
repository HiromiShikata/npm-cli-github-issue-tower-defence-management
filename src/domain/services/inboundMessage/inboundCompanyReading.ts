const LEGAL_FORM_PATTERN =
  /株式会社|有限会社|合同会社|\(株\)|（株）|㈱|\(有\)|（有）|㈲|\(同\)|（同）/g;

const LEADING_LEGAL_FORM_PATTERN = /^(株式会社|有限会社|合同会社)/;

const NAME_TERMINATOR_PATTERN =
  /(?:様|御中|さん|殿|宛|から|より|の|にて|ご).*$/;

const COMPANY_NAME_BOUNDARY = '【】\\[\\]「」()（）、。,:：';

const CORPORATE_NAME_IN_TEXT_PATTERN = new RegExp(
  `(?:株式会社|有限会社|合同会社)[^\\s${COMPANY_NAME_BOUNDARY}]{1,20}|[^\\s${COMPANY_NAME_BOUNDARY}]{1,20}(?:株式会社|有限会社|合同会社)`,
  'g',
);

const PREFIX_CORPORATE_NAME_IN_TEXT_PATTERN = new RegExp(
  `(?:株式会社|有限会社|合同会社)[^\\s${COMPANY_NAME_BOUNDARY}]{1,20}`,
  'g',
);

const KATAKANA_READING_PATTERN = /^[ァ-ヶー・]+$/;

const KANA_VOWEL_ROWS: readonly { vowel: string; kana: string }[] = [
  { vowel: 'ア', kana: 'ァアカガサザタダナハバパマャヤラワヮ' },
  { vowel: 'イ', kana: 'ィイキギシジチヂニヒビピミリヰ' },
  { vowel: 'ウ', kana: 'ゥウクグスズツヅヌフブプムュユルヴ' },
  { vowel: 'エ', kana: 'ェエケゲセゼテデネヘベペメレヱ' },
  { vowel: 'オ', kana: 'ォオコゴソゾトドノホボポモョヨロヲ' },
];

const VOWEL_OF_KANA: ReadonlyMap<string, string> = new Map(
  KANA_VOWEL_ROWS.flatMap(({ vowel, kana }) =>
    [...kana].map((char): [string, string] => [char, vowel]),
  ),
);

const toKatakana = (text: string): string =>
  text.replace(/[ぁ-ゖ]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) + 0x60),
  );

export const companyReadingKeyOf = (reading: string): string => {
  const output: string[] = [];
  for (const char of toKatakana(reading).replace(/[\s・]/g, '')) {
    const previous = output[output.length - 1];
    const previousVowel =
      previous === undefined ? undefined : VOWEL_OF_KANA.get(previous);
    if (char === 'ー') {
      output.push(previousVowel ?? char);
    } else if (char === 'ウ' && previousVowel === 'オ') {
      output.push('オ');
    } else if (char === 'イ' && previousVowel === 'エ') {
      output.push('エ');
    } else {
      output.push(char);
    }
  }
  return output.join('');
};

export const corporateNameCoreOf = (name: string): string =>
  name.replace(LEGAL_FORM_PATTERN, '').replace(/\s+/g, '');

const trimmedCorporateNameOf = (match: string): string => {
  const leadingForm = LEADING_LEGAL_FORM_PATTERN.exec(match)?.[0];
  return leadingForm === undefined
    ? match
    : leadingForm +
        match.slice(leadingForm.length).replace(NAME_TERMINATOR_PATTERN, '');
};

export const corporateNamesInTextOf = (text: string): string[] => {
  const prefixMatches = [
    ...text.matchAll(PREFIX_CORPORATE_NAME_IN_TEXT_PATTERN),
  ]
    .map((match) => ({
      end: (match.index ?? 0) + match[0].length,
      name: trimmedCorporateNameOf(match[0]),
      start: match.index ?? 0,
    }))
    .filter(({ name }) => corporateNameCoreOf(name) !== '');
  const names = [...text.matchAll(CORPORATE_NAME_IN_TEXT_PATTERN)]
    .map((match) => {
      const start = match.index ?? 0;
      const prefixMatch = prefixMatches.find(
        ({ end, start: prefixStart }) =>
          start < end && prefixStart < start + match[0].length,
      );
      return prefixMatch === undefined
        ? { name: trimmedCorporateNameOf(match[0]), start }
        : { name: prefixMatch.name, start: prefixMatch.start };
    })
    .concat(prefixMatches.map(({ name, start }) => ({ name, start })))
    .sort((left, right) => left.start - right.start)
    .map(({ name }) => name)
    .filter((name) => corporateNameCoreOf(name) !== '');
  return [...new Set(names)];
};

export const corporateNameCoresInTextOf = (text: string): string[] => [
  ...new Set(
    corporateNamesInTextOf(text).map((name) => corporateNameCoreOf(name)),
  ),
];

export const buildInboundCompanyReadingPrompt = (
  names: readonly string[],
): string =>
  [
    'Give the katakana reading of each company name as it is pronounced in Japanese. Include every plausible reading. A company name is often read with a mix of kun-readings and on-readings, so list every combination of the kun-reading and on-reading of each kanji, not only the combinations that are common words.',
    'The name is the company name without its legal form (株式会社 and similar).',
    'Use the name exactly as given in "name".',
    'Output only JSON shaped exactly as {"readings": [{"name": string, "reading": string}]}.',
    'names:',
    ...names,
  ].join('\n');

export const buildInboundCompanyNameShortlistPrompt = (
  transcriptNames: readonly string[],
  names: readonly string[],
): string =>
  [
    'Create a shortlist of candidate company names that could be read the same as one of the transcript company names in Japanese.',
    'Return only JSON shaped exactly as {"names": ["..."]}.',
    'Return names exactly as given in the candidate names list.',
    'transcript company names:',
    ...transcriptNames,
    'candidate names:',
    ...names,
  ].join('\n');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readingOfAnswer = (reading: string): string =>
  toKatakana(reading).replace(/\s/g, '');

export const parseInboundCompanyReadings = (
  rawText: string,
  names: readonly string[],
): Map<string, string[]> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Company reading returned invalid JSON');
  }
  const readings = isRecord(parsed) ? parsed.readings : undefined;
  if (!Array.isArray(readings))
    throw new Error('Company reading returned no readings array');
  const requested = new Set(names);
  const result = new Map<string, string[]>();
  for (const entry of readings) {
    if (!isRecord(entry)) continue;
    const { name, reading } = entry;
    if (
      typeof name !== 'string' ||
      typeof reading !== 'string' ||
      !requested.has(name)
    )
      continue;
    const normalizedReadings = reading
      .split(/[/／、,，]/)
      .map(readingOfAnswer)
      .filter((normalizedReading) =>
        KATAKANA_READING_PATTERN.test(normalizedReading),
      );
    const readingsForName = result.get(name) ?? [];
    for (const normalizedReading of normalizedReadings) {
      if (!readingsForName.includes(normalizedReading))
        readingsForName.push(normalizedReading);
    }
    if (normalizedReadings.length === 0) continue;
    result.set(name, readingsForName);
  }
  return result;
};

export const parseInboundCompanyNameShortlist = (
  rawText: string,
  names: readonly string[],
): string[] => {
  const jsonStart = rawText.indexOf('{');
  const jsonEnd = rawText.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd < jsonStart)
    throw new Error('Company name shortlist returned invalid JSON');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.slice(jsonStart, jsonEnd + 1));
  } catch {
    throw new Error('Company name shortlist returned invalid JSON');
  }
  const shortlistNames = isRecord(parsed) ? parsed.names : undefined;
  if (!Array.isArray(shortlistNames))
    throw new Error('Company name shortlist returned no names array');
  const requested = new Set(names);
  return shortlistNames.filter(
    (name): name is string => typeof name === 'string' && requested.has(name),
  );
};
