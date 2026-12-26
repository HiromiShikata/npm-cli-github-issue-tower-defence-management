import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadConfigFile } from './projectConfig';

describe('console web push configuration', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-push-config-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const load = (yaml: string) => {
    const filePath = path.join(directory, 'config.yml');
    fs.writeFileSync(filePath, yaml);
    return loadConfigFile(filePath);
  };

  it('parses all local-only console web push settings', () => {
    expect(
      load(
        [
          'consoleWebPushEnabled: true',
          'consoleWebPushVapidPublicKey: fake-public-key',
          'consoleWebPushVapidPrivateKey: fake-private-key',
          'consoleWebPushVapidSubject: mailto:test@example.com',
        ].join('\n'),
      ),
    ).toEqual(
      expect.objectContaining({
        consoleWebPushEnabled: true,
        consoleWebPushVapidPublicKey: 'fake-public-key',
        consoleWebPushVapidPrivateKey: 'fake-private-key',
        consoleWebPushVapidSubject: 'mailto:test@example.com',
      }),
    );
  });

  it.each([
    'consoleWebPushVapidPublicKey',
    'consoleWebPushVapidPrivateKey',
    'consoleWebPushVapidSubject',
  ])(
    'fails with the missing key name when enabled without %s',
    (missingKey) => {
      const values: Record<string, string> = {
        consoleWebPushVapidPublicKey: 'fake-public-key',
        consoleWebPushVapidPrivateKey: 'fake-private-key',
        consoleWebPushVapidSubject: 'mailto:test@example.com',
      };
      delete values[missingKey];

      expect(() =>
        load(
          [
            'consoleWebPushEnabled: true',
            ...Object.entries(values).map(([key, value]) => `${key}: ${value}`),
          ].join('\n'),
        ),
      ).toThrow(missingKey);
    },
  );

  it('leaves the feature disabled when the flag is absent or not boolean true', () => {
    expect(load('consoleWebPushEnabled: false')).not.toEqual(
      expect.objectContaining({ consoleWebPushEnabled: true }),
    );
    expect(load('consoleWebPushEnabled: enabled')).not.toEqual(
      expect.objectContaining({ consoleWebPushEnabled: true }),
    );
  });
});
