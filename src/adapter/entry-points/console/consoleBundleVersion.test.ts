import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CONSOLE_BUNDLE_VERSION_META_NAME,
  readConsoleBundleVersion,
  resolveConsoleBundleVersion,
} from './consoleBundleVersion';

describe('readConsoleBundleVersion', () => {
  it.each([
    {
      name: 'double-quoted content',
      html: `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="2.220.4">`,
      expected: '2.220.4',
    },
    {
      name: 'reversed attributes',
      html: `<meta content="2.220.4" name="${CONSOLE_BUNDLE_VERSION_META_NAME}">`,
      expected: '2.220.4',
    },
  ])('reads $name', ({ html, expected }) => {
    expect(readConsoleBundleVersion(html)).toBe(expected);
  });

  it.each([
    { name: 'missing meta', html: '<!doctype html>' },
    {
      name: 'empty content',
      html: `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="">`,
    },
  ])('throws for $name', ({ html }) => {
    expect(() => readConsoleBundleVersion(html)).toThrow(Error);
  });
});

it('reads the current bundle version on every resolve', () => {
  const uiDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-version-'));
  const indexHtmlPath = path.join(uiDistDir, 'index.html');
  try {
    fs.writeFileSync(
      indexHtmlPath,
      `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="2.220.4">`,
    );
    expect(resolveConsoleBundleVersion(uiDistDir)).toBe('2.220.4');

    fs.writeFileSync(
      indexHtmlPath,
      `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="2.220.5">`,
    );
    expect(resolveConsoleBundleVersion(uiDistDir)).toBe('2.220.5');
  } finally {
    fs.rmSync(uiDistDir, { recursive: true, force: true });
  }
});
