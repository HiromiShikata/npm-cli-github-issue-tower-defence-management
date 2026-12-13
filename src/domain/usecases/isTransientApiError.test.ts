import { isTransientApiError } from './isTransientApiError';

describe('isTransientApiError', () => {
  const transientCases: { name: string; error: unknown }[] = [
    {
      name: 'a stale GitHub Project single-select option id',
      error: new Error(
        'The single select option Id does not belong to the field',
      ),
    },
    {
      name: 'a GitHub API rate limit message',
      error: new Error('API rate limit exceeded for installation'),
    },
    { name: 'an HTTP 503 error', error: new Error('HTTP 503') },
    { name: 'an HTTP 429 error', error: new Error('HTTP 429') },
    {
      name: 'a GitHub GraphQL transient query failure message',
      error: new Error(
        'Something went wrong while executing your query on 2026-09-09T23:34:05Z. Please include `BE9A:BD63D:2E4757E:95BB975:6AA1ECEC` when reporting this issue.',
      ),
    },
    {
      name: 'a GitHub GraphQL transient query failure wrapped after a first line of context',
      error: new Error(
        'updateProjectField failed: projectId=PVT_x, fieldId=PVTSSF_x, itemId=PVTI_x, value={"singleSelectOptionId":"abc"}\nSomething went wrong while executing your query on 2026-12-10T17:05:04Z. Please include `AE4C:185E9E:1B045B8:4D66AF2:6B1ADBBE` when reporting this issue.',
      ),
    },
    {
      name: 'the GitHub GraphQL transient phrase mentioned mid-line after a wrapper prefix',
      error: new Error(
        'updateProjectField failed: note Something went wrong while executing your query on 2026-12-10T17:05:04Z',
      ),
    },
    {
      name: 'an API-prefixed status code not covered by the rate limit check',
      error: new Error('Failed to write to Internal Reporting API: 500'),
    },
    {
      name: 'a bare 503 status code on a line after a wrapper prefix',
      error: new Error(
        'updateProjectField failed: projectId=PVT_test, fieldId=PVTF_test, itemId=PVTI_test\n503',
      ),
    },
    {
      name: 'a ky NetworkError raised after retries are exhausted',
      error: Object.assign(
        new Error(
          'Request failed due to a network error: GET https://api.github.com/users/HiromiShikata/projectsV2/48/fields?per_page=100',
        ),
        { name: 'NetworkError' },
      ),
    },
    {
      name: 'a network-error message whose Error name was not set to NetworkError',
      error: new Error(
        'Request failed due to a network error: GET https://api.github.com/users/HiromiShikata/projectsV2/48/fields?per_page=100',
      ),
    },
    {
      name: 'a ky network-error message wrapped after a first line of context',
      error: new Error(
        'some context\nRequest failed due to a network error: GET https://api.github.com/users/example/projectsV2/1/fields?per_page=100',
      ),
    },
    {
      name: 'a ky network-error phrase mentioned mid-line after a wrapper prefix',
      error: new Error(
        'note: Request failed due to a network error: GET https://api.github.com/users/example/projectsV2/1/fields?per_page=100',
      ),
    },
  ];

  it.each(transientCases)(
    'returns true for $name',
    ({ error }: { error: unknown }) => {
      expect(isTransientApiError(error)).toBe(true);
    },
  );

  const nonTransientCases: { name: string; error: unknown }[] = [
    {
      name: 'an HTTP 401 error',
      error: new Error('HTTP 401'),
    },
    {
      name: 'a GitHub bad credentials message',
      error: new Error('Bad credentials'),
    },
    {
      name: 'an HTTP 401 credential rejection',
      error: new Error('Bad credentials (HTTP 401)'),
    },
    {
      name: 'a validation failure message',
      error: new Error("Validation Failed: Title can't be blank"),
    },
    {
      name: 'a thrown non-Error string value',
      error: 'just a plain string, not an Error instance',
    },
    {
      name: 'a colon-prefixed number that is not an API status code',
      error: new Error('Order number: 500'),
    },
    {
      name: 'an unrelated error that merely contains "went wrong" elsewhere',
      error: new Error(
        'Order processing failed: something went wrong while processing your payment, please retry',
      ),
    },
    {
      name: 'a line starting with a number that is not an HTTP status code',
      error: new Error('wrapper failed\n42 records skipped'),
    },
  ];

  it.each(nonTransientCases)(
    'returns false for $name',
    ({ error }: { error: unknown }) => {
      expect(isTransientApiError(error)).toBe(false);
    },
  );

  it('does not throw when given a non-Error value', () => {
    expect(() => isTransientApiError('plain string error')).not.toThrow();
    expect(() => isTransientApiError(undefined)).not.toThrow();
    expect(() => isTransientApiError(null)).not.toThrow();
    expect(() => isTransientApiError(42)).not.toThrow();
  });

  it.each([
    {
      name: 'all inner errors are transient',
      error: new AggregateError([
        new Error('HTTP 503'),
        new Error(
          'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
        ),
      ]),
      expected: true,
    },
    {
      name: 'one transient and one non-transient inner error',
      error: new AggregateError(
        [new Error('HTTP 503'), new Error('Validation Failed')],
        'Something went wrong while executing your query on',
      ),
      expected: false,
    },
    {
      name: 'only non-transient inner errors',
      error: new AggregateError([new Error('Validation Failed')]),
      expected: false,
    },
    {
      name: 'no inner errors',
      error: new AggregateError(
        [],
        'Something went wrong while executing your query on',
      ),
      expected: false,
    },
    {
      name: 'nested aggregate errors are all transient',
      error: new AggregateError([
        new AggregateError([new Error('HTTP 503')]),
        new Error('Request failed due to a network error'),
      ]),
      expected: true,
    },
    {
      name: 'nested aggregate errors contain a non-transient error',
      error: new AggregateError([
        new AggregateError([
          new Error('Bad credentials'),
          new Error('Validation Failed'),
        ]),
      ]),
      expected: false,
    },
  ])('classifies AggregateError $name', ({ error, expected }) => {
    expect(isTransientApiError(error)).toBe(expected);
  });
});
