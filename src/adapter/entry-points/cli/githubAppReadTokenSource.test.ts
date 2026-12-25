import { createGithubAppReadTokenSource } from './githubAppTokenMinter';

const REMINT_AGE_MILLISECONDS = 50 * 60 * 1000;

describe('createGithubAppReadTokenSource', () => {
  it('returns no tokens and never mints when no key path is configured', async () => {
    const mint = jest.fn(async (): Promise<string[]> => ['unexpected']);
    const source = createGithubAppReadTokenSource([], mint, () => 0);

    expect(await source()).toEqual([]);
    expect(mint).not.toHaveBeenCalled();
  });

  it('reuses minted tokens until they are 50 minutes old', async () => {
    let nowMilliseconds = 0;
    const mint = jest.fn(async (): Promise<string[]> => ['app-a', 'app-b']);
    const source = createGithubAppReadTokenSource(
      ['/keys/a.pem'],
      mint,
      () => nowMilliseconds,
    );

    expect(await source()).toEqual(['app-a', 'app-b']);
    nowMilliseconds = REMINT_AGE_MILLISECONDS - 1;
    expect(await source()).toEqual(['app-a', 'app-b']);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('mints again once the tokens reach 50 minutes', async () => {
    let nowMilliseconds = 0;
    const mint = jest
      .fn<Promise<string[]>, [string[]]>()
      .mockResolvedValueOnce(['old'])
      .mockResolvedValueOnce(['new']);
    const source = createGithubAppReadTokenSource(
      ['/keys/a.pem'],
      mint,
      () => nowMilliseconds,
    );

    await source();
    nowMilliseconds = REMINT_AGE_MILLISECONDS;

    expect(await source()).toEqual(['new']);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('does not keep an empty mint result, so the next read mints again', async () => {
    const mint = jest
      .fn<Promise<string[]>, [string[]]>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['app-a']);
    const source = createGithubAppReadTokenSource(
      ['/keys/a.pem'],
      mint,
      () => 0,
    );

    expect(await source()).toEqual([]);
    expect(await source()).toEqual(['app-a']);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('shares one mint between concurrent reads', async () => {
    const mint = jest.fn(async (): Promise<string[]> => ['app-a']);
    const source = createGithubAppReadTokenSource(
      ['/keys/a.pem'],
      mint,
      () => 0,
    );

    expect(await Promise.all([source(), source()])).toEqual([
      ['app-a'],
      ['app-a'],
    ]);
    expect(mint).toHaveBeenCalledTimes(1);
  });
});
