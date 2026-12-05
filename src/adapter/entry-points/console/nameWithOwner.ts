export type NameWithOwnerParts = {
  owner: string;
  repositoryName: string;
};

const NAME_WITH_OWNER_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export const parseNameWithOwner = (
  value: unknown,
): NameWithOwnerParts | null => {
  if (typeof value !== 'string' || !NAME_WITH_OWNER_PATTERN.test(value)) {
    return null;
  }
  const separatorIndex = value.indexOf('/');
  const owner = value.slice(0, separatorIndex);
  const repositoryName = value.slice(separatorIndex + 1);
  if (
    owner === '.' ||
    owner === '..' ||
    repositoryName === '.' ||
    repositoryName === '..'
  ) {
    return null;
  }
  return {
    owner,
    repositoryName,
  };
};
