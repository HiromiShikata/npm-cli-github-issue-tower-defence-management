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
    forwardingAddresses?: string[];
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
    chatServiceAccountKeyFilePath?: string;
    chatDelegatedUserEmail?: string;
  };
  calendarDecline?: {
    ownerAddress: string;
    internalDomains: string[];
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
const forwardingAddresses = (
  r: Record<string, unknown>,
): string[] | undefined => {
  const value = r.forwardingAddresses;
  if (value === undefined) return undefined;
  const isNonEmptyStringArray = (items: unknown): items is string[] =>
    Array.isArray(items) &&
    items.every(
      (entry): entry is string =>
        typeof entry === 'string' && entry.trim() !== '',
    );
  if (!isNonEmptyStringArray(value))
    throw new Error(
      'forwardingAddresses must be an array of non-empty strings',
    );
  return value;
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
const calendarDecline = (
  value: unknown,
): InboundServeConfig['calendarDecline'] => {
  if (value === undefined) return undefined;
  if (!record(value)) throw new Error('calendarDecline must be an object');
  if (
    !Array.isArray(value.internalDomains) ||
    value.internalDomains.length === 0 ||
    value.internalDomains.some(
      (entry) => typeof entry !== 'string' || entry.trim() === '',
    )
  )
    throw new Error(
      'calendarDecline.internalDomains must be a non-empty string array',
    );
  return {
    ownerAddress: str(value, 'ownerAddress', 'calendarDecline'),
    internalDomains: value.internalDomains.filter(
      (entry): entry is string => typeof entry === 'string',
    ),
  };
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
  return {
    stateFilePath: str(raw, 'stateFilePath', 'serve'),
    sweepIntervalMinutes: pos(raw, 'sweepIntervalMinutes', 'serve'),
    stallThresholdMinutes: pos(raw, 'stallThresholdMinutes', 'serve'),
    renewalMarginMinutes: pos(raw, 'renewalMarginMinutes', 'serve'),
    gmail: {
      ...(!Object.hasOwn(gmail, 'dmarcAggregateAllPassSkip')
        ? {}
        : {
            dmarcAggregateAllPassSkip: dmarcAggregateAllPassSkip(gmail),
          }),
      ...(consumedCodeNotice(gmail) === undefined
        ? {}
        : { consumedCodeNotice: consumedCodeNotice(gmail) }),
      mailboxAddress: str(gmail, 'mailboxAddress', 'gmail'),
      ...(forwardingAddresses(gmail) === undefined
        ? {}
        : { forwardingAddresses: forwardingAddresses(gmail) }),
      topicName: str(gmail, 'topicName', 'gmail'),
      subscriptionName: str(gmail, 'subscriptionName', 'gmail'),
      serviceAccountKeyFilePath: str(
        gmail,
        'serviceAccountKeyFilePath',
        'gmail',
      ),
      userOAuthCredentialsFilePath: str(
        gmail,
        'userOAuthCredentialsFilePath',
        'gmail',
      ),
      receivedLabelNames: {
        recorded: str(labels, 'recorded', 'receivedLabelNames'),
        newTask: str(labels, 'newTask', 'receivedLabelNames'),
        noAction: str(labels, 'noAction', 'receivedLabelNames'),
      },
    },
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
      ...(chat.chatServiceAccountKeyFilePath === undefined
        ? {}
        : {
            chatServiceAccountKeyFilePath: str(
              chat,
              'chatServiceAccountKeyFilePath',
              'chat',
            ),
          }),
      ...(chat.chatDelegatedUserEmail === undefined
        ? {}
        : {
            chatDelegatedUserEmail: str(chat, 'chatDelegatedUserEmail', 'chat'),
          }),
    },
    ...(calendarDecline(raw.calendarDecline) === undefined
      ? {}
      : { calendarDecline: calendarDecline(raw.calendarDecline) }),
  };
};

/**
 * The addresses whose forwarded SMS is trusted: the receiving mailbox
 * followed by the configured gmail.forwardingAddresses.
 */
export const inboundOwnMailboxAddressesOf = (gmail: {
  mailboxAddress: string;
  forwardingAddresses?: readonly string[];
}): string[] => [gmail.mailboxAddress, ...(gmail.forwardingAddresses ?? [])];

/**
 * Reads the same list from a raw configuration document. Returns an empty
 * list when the serve section or the mailbox address is absent.
 */
export const inboundOwnMailboxAddressesOfConfigDocument = (
  document: unknown,
): string[] => {
  if (!record(document) || !record(document.inboundMessageIngest)) return [];
  const serve = document.inboundMessageIngest.serve;
  if (!record(serve) || !record(serve.gmail)) return [];
  const mailboxAddress = serve.gmail.mailboxAddress;
  if (typeof mailboxAddress !== 'string') return [];
  const forwardingAddresses = Array.isArray(serve.gmail.forwardingAddresses)
    ? serve.gmail.forwardingAddresses.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  return inboundOwnMailboxAddressesOf({ mailboxAddress, forwardingAddresses });
};
