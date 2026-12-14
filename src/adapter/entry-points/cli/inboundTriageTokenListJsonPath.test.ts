import fs from 'fs';
import os from 'os';
import path from 'path';
import { inboundTriageTokenListJsonPathOf } from './inboundTriageTokenListJsonPath';

describe('inboundTriageTokenListJsonPathOf', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-token-path-'));
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
  });

  afterEach(() => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test.each([
    {
      name: 'option file wins',
      optionFile: 'option.yaml',
      optionContents: 'claudeCodeOauthTokenListJsonPath: option.json\n',
      mainContents: 'claudeCodeOauthTokenListJsonPath: main.json\n',
      environment: undefined,
      expected: 'option.json',
    },
    {
      name: 'main config key is used',
      optionFile: undefined,
      optionContents: undefined,
      mainContents: 'claudeCodeOauthTokenListJsonPath: main.json\n',
      environment: undefined,
      expected: 'main.json',
    },
    {
      name: 'environment variable is used',
      optionFile: undefined,
      optionContents: undefined,
      mainContents: 'other: value\n',
      environment: 'environment.json',
      expected: 'environment.json',
    },
  ])('$name', (testCase) => {
    const configFilePath = path.join(directory, 'config.yaml');
    fs.writeFileSync(configFilePath, testCase.mainContents);
    const tokenConfigFilePath =
      testCase.optionFile === undefined
        ? undefined
        : path.join(directory, testCase.optionFile);
    if (tokenConfigFilePath !== undefined) {
      fs.writeFileSync(tokenConfigFilePath, testCase.optionContents ?? '');
    }
    if (testCase.environment !== undefined) {
      process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = testCase.environment;
    }

    expect(
      inboundTriageTokenListJsonPathOf({
        configFilePath,
        ...(tokenConfigFilePath === undefined ? {} : { tokenConfigFilePath }),
      }),
    ).toBe(testCase.expected);
  });

  test('returns null and writes one warning when no source is configured', () => {
    const configFilePath = path.join(directory, 'config.yaml');
    fs.writeFileSync(configFilePath, 'other: value\n');
    const stderrWrite = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    try {
      expect(inboundTriageTokenListJsonPathOf({ configFilePath })).toBeNull();
      expect(stderrWrite).toHaveBeenCalledTimes(1);
      expect(stderrWrite).toHaveBeenCalledWith(
        'inbound triage OAuth token source is not configured: provide --tokenConfigFilePath, claudeCodeOauthTokenListJsonPath in --configFilePath, or CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH; triage will fail until it is configured.\n',
      );
    } finally {
      stderrWrite.mockRestore();
    }
  });

  test('throws when the option file has no token list path string', () => {
    const configFilePath = path.join(directory, 'config.yaml');
    const tokenConfigFilePath = path.join(directory, 'token-config.yaml');
    fs.writeFileSync(configFilePath, 'other: value\n');
    fs.writeFileSync(tokenConfigFilePath, 'other: value\n');

    expect(() =>
      inboundTriageTokenListJsonPathOf({
        configFilePath,
        tokenConfigFilePath,
      }),
    ).toThrow(
      'token configuration must contain claudeCodeOauthTokenListJsonPath as a string',
    );
  });
});
