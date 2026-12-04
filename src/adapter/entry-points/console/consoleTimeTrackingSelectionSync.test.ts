import {
  parseExternalSelectionResponse,
  safeExternalMessage,
} from './consoleTimeTrackingSelectionSync';

const config = {
  endpointUrl: 'https://example.test/selection',
  apiKey: 'key with spaces+symbols',
  unchangedPjcodes: ['fixed'],
};

describe('console time tracking selection response handling', () => {
  it('accepts an ng response with an omitted selection', () => {
    expect(
      parseExternalSelectionResponse({ result: 'ng', message: 'not selected' }),
    ).toEqual({ result: 'ng', message: 'not selected', selection: null });
  });

  it('rejects an ok response with an omitted selection', () => {
    expect(parseExternalSelectionResponse({ result: 'ok' })).toBeNull();
  });
});

describe('safeExternalMessage', () => {
  it('redacts the URL-serialized API key, including plus-encoded spaces', () => {
    const serializedRequest =
      'https://example.test/selection?key=key+with+spaces%2Bsymbols&client=tdpm-console';
    const safe = safeExternalMessage(serializedRequest, config);
    expect(safe).not.toContain('key+with+spaces');
    expect(safe).not.toContain(config.apiKey);
    expect(safe).toContain('[redacted]');
  });
});
