import {
  isRealHostname,
  registrableDomainOf,
  senderRegistrableDomainOf,
} from './inboundActivityHostname';

describe('inbound activity hostname helpers', () => {
  it.each([
    { input: '', expected: false },
    { input: 'localhost', expected: false },
    { input: '192.0.2.1', expected: false },
    { input: '2001:db8::1', expected: false },
    { input: 'bad_label.example.com', expected: false },
    { input: 'report.json', expected: false },
    { input: 'WORK.Example.COM.', expected: true },
    { input: 'agent-1.example.com', expected: true },
  ])(
    'classifies $input as a real hostname: $expected',
    ({ input, expected }) => {
      expect(isRealHostname(input)).toBe(expected);
    },
  );

  it.each([
    { input: 'HOST.Example.COM', expected: 'example.com' },
    { input: 'service.example.co.jp', expected: 'example.co.jp' },
    { input: 'service.example.ac.uk', expected: 'example.ac.uk' },
    { input: 'single', expected: 'single' },
  ])('gets the registrable domain of $input', ({ input, expected }) => {
    expect(registrableDomainOf(input)).toBe(expected);
  });

  it.each([
    { input: null, expected: null },
    { input: 'sender@example.co.jp', expected: 'example.co.jp' },
    { input: 'Name <sender@Example.COM>', expected: 'example.com' },
    { input: 'sender-without-at', expected: null },
  ])(
    'gets the sender registrable domain from $input',
    ({ input, expected }) => {
      expect(senderRegistrableDomainOf(input)).toBe(expected);
    },
  );
});
