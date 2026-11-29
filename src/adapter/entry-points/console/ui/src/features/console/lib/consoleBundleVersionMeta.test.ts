import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CONSOLE_BUNDLE_VERSION_META_NAME,
  readConsoleBundleVersion,
} from '../../../../../consoleBundleVersion';
import { injectConsoleBundleVersionMeta } from './consoleBundleVersionMeta';

describe('injectConsoleBundleVersionMeta', () => {
  it.each([
    {
      name: 'minimal document',
      html: '<html><head></head></html>',
      expected: `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="3.0.0">`,
    },
    {
      name: 'head with attributes',
      html: '<html><head lang="ja"></head></html>',
      expected: `<meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="3.0.0">`,
    },
  ])('injects the version into a $name', ({ html, expected }) => {
    expect(injectConsoleBundleVersionMeta(html, '3.0.0')).toContain(expected);
  });

  it('throws when the document has no head tag', () => {
    expect(() =>
      injectConsoleBundleVersionMeta('<html><body></body></html>', '3.0.0'),
    ).toThrow(Error);
  });

  it('round-trips the injected version through the server reader', () => {
    const html = '<html><head></head></html>';
    expect(
      readConsoleBundleVersion(injectConsoleBundleVersionMeta(html, '3.0.0')),
    ).toBe('3.0.0');
  });

  it('round-trips the shipped UI shell through the server reader', () => {
    const html = readFileSync(
      path.resolve(__dirname, '../../../..', 'index.html'),
      'utf8',
    );
    expect(
      readConsoleBundleVersion(injectConsoleBundleVersionMeta(html, '3.0.0')),
    ).toBe('3.0.0');
  });
});
