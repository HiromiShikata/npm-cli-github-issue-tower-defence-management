import type { InboundOperationsConfig } from '../../entities/inboundMessage/InboundOperationsConfig';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);
const requiredString = (
  value: Record<string, unknown>,
  key: string,
): string => {
  const item = value[key];
  if (typeof item !== 'string' || item.trim() === '')
    throw new Error(`${key} must be a non-empty string`);
  return item;
};
const requiredSlackChannelTypes = (
  value: Record<string, unknown>,
): ('public_channel' | 'private_channel')[] => {
  const channelTypes = value.channelTypes;
  if (!isUnknownArray(channelTypes) || channelTypes.length === 0)
    throw new Error(
      'channelTypes must be a non-empty array of unique channel types',
    );
  const parsedChannelTypes: ('public_channel' | 'private_channel')[] = [];
  for (const channelType of channelTypes) {
    if (channelType !== 'public_channel' && channelType !== 'private_channel')
      throw new Error(
        'channelTypes must be a non-empty array of unique channel types',
      );
    if (parsedChannelTypes.includes(channelType))
      throw new Error(
        'channelTypes must be a non-empty array of unique channel types',
      );
    parsedChannelTypes.push(channelType);
  }
  return parsedChannelTypes;
};
export const parseInboundOperationsConfig = (
  raw: unknown,
): InboundOperationsConfig => {
  if (!isRecord(raw)) throw new Error('inboundMessageIngest must be an object');
  const stateDirectoryPath = requiredString(raw, 'stateDirectoryPath');
  if (!isRecord(raw.opusCheck)) throw new Error('opusCheck must be an object');
  const opusCheck = {
    model: requiredString(raw.opusCheck, 'model'),
    rulesFilePath: requiredString(raw.opusCheck, 'rulesFilePath'),
  };
  if (!Array.isArray(raw.projects) || raw.projects.length === 0)
    throw new Error('projects must be a non-empty array');
  const codes = new Set<string>();
  const projects = raw.projects.map((item) => {
    if (!isRecord(item)) throw new Error('project must be an object');
    const projectCode = requiredString(item, 'projectCode');
    const projectUrl = requiredString(item, 'projectUrl');
    if (!/^https:\/\/github\.com\/.+/.test(projectUrl))
      throw new Error('projectUrl must be a GitHub URL');
    if (codes.has(projectCode))
      throw new Error(`duplicate projectCode: ${projectCode}`);
    codes.add(projectCode);
    return { projectCode, projectUrl };
  });
  let slack = null;
  if (raw.slack !== null && raw.slack !== undefined) {
    if (!isRecord(raw.slack)) throw new Error('slack must be an object');
    const userTokenFilePath =
      raw.slack.userTokenFilePath === undefined
        ? undefined
        : requiredString(raw.slack, 'userTokenFilePath');
    const userTokenCookieFilePath =
      raw.slack.userTokenCookieFilePath === undefined
        ? undefined
        : requiredString(raw.slack, 'userTokenCookieFilePath');
    if (
      userTokenCookieFilePath !== undefined &&
      userTokenFilePath === undefined
    )
      throw new Error(
        'userTokenCookieFilePath requires userTokenFilePath; both fields must be configured together',
      );
    slack = {
      botTokenFilePath: requiredString(raw.slack, 'botTokenFilePath'),
      botUserId: requiredString(raw.slack, 'botUserId'),
      channelTypes: requiredSlackChannelTypes(raw.slack),
      ...(userTokenFilePath === undefined ? {} : { userTokenFilePath }),
      ...(userTokenCookieFilePath === undefined
        ? {}
        : { userTokenCookieFilePath }),
    };
  }
  return { stateDirectoryPath, opusCheck, slack, projects };
};
