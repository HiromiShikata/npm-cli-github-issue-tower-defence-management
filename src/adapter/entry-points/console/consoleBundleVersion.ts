import * as fs from 'fs';
import * as path from 'path';
import { CONSOLE_BUNDLE_VERSION_META_NAME } from './ui/src/features/console/lib/consoleBundleVersionMeta';

export { CONSOLE_BUNDLE_VERSION_META_NAME } from './ui/src/features/console/lib/consoleBundleVersionMeta';

export const CONSOLE_VERSION_HEADER = 'X-Tdpm-Console-Version';

export const readConsoleBundleVersion = (indexHtml: string): string => {
  const metaTags = indexHtml.match(/<meta\b[^>]*>/gi) ?? [];
  for (const metaTag of metaTags) {
    const attributes = new Map<string, string>();
    const attributePattern = /([\w:-]+)\s*=\s*["']([^"']*)["']/g;
    for (const match of metaTag.matchAll(attributePattern)) {
      attributes.set(match[1].toLowerCase(), match[2]);
    }
    if (attributes.get('name') !== CONSOLE_BUNDLE_VERSION_META_NAME) {
      continue;
    }
    const version = attributes.get('content');
    if (version !== undefined && version.length > 0) return version;
    throw new Error('Console bundle version meta tag has empty content');
  }
  throw new Error('Console bundle version meta tag is missing');
};

export const resolveConsoleBundleVersion = (uiDistDir: string): string =>
  readConsoleBundleVersion(
    fs.readFileSync(path.join(uiDistDir, 'index.html'), 'utf8'),
  );
