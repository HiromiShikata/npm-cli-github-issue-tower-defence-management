import path from 'node:path';
import {
  consoleV2ProjectDirectoryPath,
  ConsoleV2InvalidProjectCodeError,
} from './consoleV2ProjectStorePath';

describe('consoleV2ProjectDirectoryPath', () => {
  it('rejects invalid project codes', () => {
    const cases = ['', '../x', 'a/b', '.hidden'];

    for (const projectCode of cases) {
      expect(() => consoleV2ProjectDirectoryPath('/base', projectCode)).toThrow(
        ConsoleV2InvalidProjectCodeError,
      );
    }
  });

  it('returns the v2 project directory for valid project codes', () => {
    const cases = ['UMINO-1', 'A_B2'];

    for (const projectCode of cases) {
      expect(consoleV2ProjectDirectoryPath('/base', projectCode)).toBe(
        path.join('/base', 'v2', projectCode),
      );
    }
  });
});
