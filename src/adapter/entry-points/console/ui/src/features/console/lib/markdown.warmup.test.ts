describe('markdown renderer warm-up', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.resetModules();
    window.history.replaceState(null, '', '/');
  });

  it.each([
    { hash: '#item/123', warmUpRuns: false },
    { hash: '#items', warmUpRuns: true },
  ])('warms up the renderer for $hash', ({ hash, warmUpRuns }) => {
    jest.useFakeTimers();
    window.history.replaceState(null, '', hash);

    const markedParse = jest.fn(() => '');
    jest.doMock('marked', () => {
      const actual = jest.requireActual('marked');
      return {
        ...actual,
        marked: {
          ...actual.marked,
          parse: markedParse,
        },
      };
    });

    jest.isolateModules(() => {
      require('./markdown');
    });

    expect(markedParse).not.toHaveBeenCalled();
    jest.runOnlyPendingTimers();
    expect(markedParse).toHaveBeenCalledTimes(warmUpRuns ? 1 : 0);
  });
});
