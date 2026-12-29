import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { loadConfigFile, mergeConfigs } from './index';

describe('CLI status-change notification configuration', () => {
  it('keeps inTmuxConsoleBaseUrl through file loading and config merging', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-change-'));
    const file = path.join(directory, 'config.yml');
    fs.writeFileSync(
      file,
      YAML.stringify({ inTmuxConsoleBaseUrl: 'http://127.0.0.1:12345' }),
    );

    try {
      const loaded = loadConfigFile(file);
      const merged = mergeConfigs(loaded, {}, {});
      expect(loaded.inTmuxConsoleBaseUrl).toBe('http://127.0.0.1:12345');
      expect(merged.inTmuxConsoleBaseUrl).toBe('http://127.0.0.1:12345');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
