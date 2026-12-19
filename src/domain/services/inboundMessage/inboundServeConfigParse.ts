export type InboundServeConfig = {
  stateFilePath: string;
  sweepIntervalMinutes: number;
  stallThresholdMinutes: number;
  renewalMarginMinutes: number;
  gmail: {
    dmarcAggregateAllPassSkip?: boolean;
    consumedCodeNotice?: {
      subjectIncludesAny: string[];
      labelName: string;
      waitMinutes: number;
    };
    mailboxAddress: string;
    topicName: string;
    subscriptionName: string;
    serviceAccountKeyFilePath: string;
    userOAuthCredentialsFilePath: string;
    receivedLabelNames: { recorded: string; newTask: string; noAction: string };
  };
  chat: {
    mailboxUserName: string;
    subscriptionName: string;
    targetResource: string;
    eventType: string;
    notificationTopicName: string;
    subscriptionPullName: string;
    serviceAccountKeyFilePath: string;
    userOAuthCredentialsFilePath: string;
  };
};
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (r: Record<string, unknown>, k: string, p: string): string => {
  if (typeof r[k] !== 'string' || r[k].trim() === '')
    throw new Error(`${p}.${k} must be a non-empty string`);
  return r[k];
};
const consumedCodeNotice = (
  r: Record<string, unknown>,
): InboundServeConfig['gmail']['consumedCodeNotice'] => {
  const value = r.consumedCodeNotice;
  if (value === undefined) return undefined;
  if (!record(value)) throw new Error('consumedCodeNotice must be an object');
  if (
    !Array.isArray(value.subjectIncludesAny) ||
    value.subjectIncludesAny.length === 0 ||
    value.subjectIncludesAny.some((entry) => typeof entry !== 'string')
  )
    throw new Error(
      'consumedCodeNotice.subjectIncludesAny must be a non-empty string array',
    );
  if (typeof value.labelName !== 'string' || value.labelName.trim() === '')
    throw new Error('consumedCodeNotice.labelName must be a non-empty string');
  if (
    typeof value.waitMinutes !== 'number' ||
    !Number.isFinite(value.waitMinutes) ||
    value.waitMinutes < 0
  )
    throw new Error(
      'consumedCodeNotice.waitMinutes must be a non-negative finite number',
    );
  return {
    subjectIncludesAny: value.subjectIncludesAny.filter(
      (entry): entry is string => typeof entry === 'string',
    ),
    labelName: value.labelName,
    waitMinutes: value.waitMinutes,
  };
};
const dmarcAggregateAllPassSkip = (r: Record<string, unknown>): boolean => {
  if (r.dmarcAggregateAllPassSkip === undefined) return false;
  if (typeof r.dmarcAggregateAllPassSkip !== 'boolean')
    throw new Error('dmarcAggregateAllPassSkip must be a boolean');
  return r.dmarcAggregateAllPassSkip;
};
const pos = (r: Record<string, unknown>, k: string, p: string): number => {
  if (typeof r[k] !== 'number' || !Number.isInteger(r[k]) || r[k] <= 0)
    throw new Error(`${p}.${k} must be a positive integer`);
  return r[k];
};
export const parseInboundServeConfig = (raw: unknown): InboundServeConfig => {
  if (!record(raw))
    throw new Error('inboundMessageIngest.serve must be an object');
  const gmail = raw.gmail,
    chat = raw.chat;
  if (!record(gmail)) throw new Error('gmail must be an object');
  if (!record(chat)) throw new Error('chat must be an object');
  if (!record(gmail.receivedLabelNames))
    throw new Error('receivedLabelNames must be an object');
  const labels = gmail.receivedLabelNames;
  const parsedGmail: InboundServeConfig['gmail'] = {
    mailboxAddress: '',
    topicName: '',
    subscriptionName: '',
    serviceAccountKeyFilePath: '',
    userOAuthCredentialsFilePath: '',
    receivedLabelNames: { recorded: '', newTask: '', noAction: '' },
  };
  Object.setPrototypeOf(parsedGmail, { dmarcAggregateAllPassSkip: false });
  if (gmail.dmarcAggregateAllPassSkip !== undefined)
    parsedGmail.dmarcAggregateAllPassSkip = dmarcAggregateAllPassSkip(gmail);
  const notice = consumedCodeNotice(gmail);
  if (notice !== undefined) parsedGmail.consumedCodeNotice = notice;
  parsedGmail.mailboxAddress = str(gmail, 'mailboxAddress', 'gmail');
  parsedGmail.topicName = str(gmail, 'topicName', 'gmail');
  parsedGmail.subscriptionName = str(gmail, 'subscriptionName', 'gmail');
  parsedGmail.serviceAccountKeyFilePath = str(
    gmail,
    'serviceAccountKeyFilePath',
    'gmail',
  );
  parsedGmail.userOAuthCredentialsFilePath = str(
    gmail,
    'userOAuthCredentialsFilePath',
    'gmail',
  );
  parsedGmail.receivedLabelNames = {
    recorded: str(labels, 'recorded', 'receivedLabelNames'),
    newTask: str(labels, 'newTask', 'receivedLabelNames'),
    noAction: str(labels, 'noAction', 'receivedLabelNames'),
  };
  return {
    stateFilePath: str(raw, 'stateFilePath', 'serve'),
    sweepIntervalMinutes: pos(raw, 'sweepIntervalMinutes', 'serve'),
    stallThresholdMinutes: pos(raw, 'stallThresholdMinutes', 'serve'),
    renewalMarginMinutes: pos(raw, 'renewalMarginMinutes', 'serve'),
    gmail: parsedGmail,
    chat: {
      mailboxUserName: str(chat, 'mailboxUserName', 'chat'),
      subscriptionName: str(chat, 'subscriptionName', 'chat'),
      targetResource: str(chat, 'targetResource', 'chat'),
      eventType: str(chat, 'eventType', 'chat'),
      notificationTopicName: str(chat, 'notificationTopicName', 'chat'),
      subscriptionPullName: str(chat, 'subscriptionPullName', 'chat'),
      serviceAccountKeyFilePath: str(chat, 'serviceAccountKeyFilePath', 'chat'),
      userOAuthCredentialsFilePath: str(
        chat,
        'userOAuthCredentialsFilePath',
        'chat',
      ),
    },
  };
};
