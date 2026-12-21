import { parseOwnerCalendarConfig } from './inboundOwnerCalendarConfigParse';

describe('parseOwnerCalendarConfig', () => {
  it('returns undefined when ownerCalendar is absent', () => {
    expect(parseOwnerCalendarConfig({})).toBeUndefined();
  });

  it('parses all required fields', () => {
    expect(
      parseOwnerCalendarConfig({
        calendarId: 'owner-calendar',
        serviceAccountKeyFilePath: '/path/to/key.json',
        impersonatedUserAddress: 'someone@example.com',
      }),
    ).toEqual({
      calendarId: 'owner-calendar',
      serviceAccountKeyFilePath: '/path/to/key.json',
      impersonatedUserAddress: 'someone@example.com',
    });
  });

  it.each([
    'calendarId',
    'serviceAccountKeyFilePath',
    'impersonatedUserAddress',
  ])('throws when %s is missing', (missingField) => {
    const raw = {
      calendarId: 'owner-calendar',
      serviceAccountKeyFilePath: '/path/to/key.json',
      impersonatedUserAddress: 'someone@example.com',
      [missingField]: '',
    };
    expect(() => parseOwnerCalendarConfig(raw)).toThrow(missingField);
  });
});
