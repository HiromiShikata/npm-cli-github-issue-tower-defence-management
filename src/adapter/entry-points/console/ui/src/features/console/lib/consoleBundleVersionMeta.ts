export const CONSOLE_BUNDLE_VERSION_META_NAME = 'tdpm-console-bundle-version';

export const injectConsoleBundleVersionMeta = (
  html: string,
  version: string,
): string => {
  const headTag = /<head\b[^>]*>/i;
  if (!headTag.test(html))
    throw new Error('Console bundle version meta tag requires a head tag');
  return html.replace(
    headTag,
    (tag) =>
      `${tag}\n    <meta name="${CONSOLE_BUNDLE_VERSION_META_NAME}" content="${version}">`,
  );
};
