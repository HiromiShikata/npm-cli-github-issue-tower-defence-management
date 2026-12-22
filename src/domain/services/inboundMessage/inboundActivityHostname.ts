const FILE_EXTENSIONS = new Set([
  'txt',
  'json',
  'yaml',
  'yml',
  'md',
  'py',
  'js',
  'ts',
  'sh',
  'log',
  'csv',
  'xml',
  'html',
  'css',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'pdf',
  'zip',
  'tar',
  'gz',
]);

export const isRealHostname = (host: string): boolean => {
  const normalized = host.toLowerCase().replace(/\.$/, '');
  if (
    normalized === '' ||
    normalized === 'localhost' ||
    normalized.includes(':')
  )
    return false;
  if (/^\d+(?:\.\d+){3}$/.test(normalized)) return false;
  const labels = normalized.split('.');
  return (
    labels.every((label) => /^[a-z0-9-]+$/.test(label)) &&
    !FILE_EXTENSIONS.has(labels.at(-1) ?? '')
  );
};

export const registrableDomainOf = (domain: string): string => {
  const labels = domain.toLowerCase().replace(/\.$/, '').split('.');
  if (labels.length <= 2) return labels.join('.');
  const secondLast = labels.at(-2) ?? '';
  return ['co', 'ne', 'go', 'ac', 'com', 'net', 'org'].includes(secondLast)
    ? labels.slice(-3).join('.')
    : labels.slice(-2).join('.');
};

export const senderRegistrableDomainOf = (
  senderAddress: string | null,
): string | null => {
  if (senderAddress === null || !senderAddress.includes('@')) return null;
  const domain = senderAddress
    .slice(senderAddress.lastIndexOf('@') + 1)
    .trim()
    .toLowerCase()
    .replace(/>$/, '');
  return registrableDomainOf(domain);
};
