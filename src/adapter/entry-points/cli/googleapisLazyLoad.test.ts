let mockGoogleapisLoaded = false;

jest.mock('googleapis', () => {
  mockGoogleapisLoaded = true;
  return { google: {} };
});

test('does not load googleapis when the CLI entry point is loaded', async () => {
  mockGoogleapisLoaded = false;

  await jest.isolateModulesAsync(async () => {
    await import('./index');
  });

  expect(mockGoogleapisLoaded).toBe(false);
});
