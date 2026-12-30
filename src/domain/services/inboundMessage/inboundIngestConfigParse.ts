import type {
  InboundIngestConfig,
  InboundIngestProjectConfig,
  InboundNewTaskLabelRule,
} from '../../entities/inboundMessage/InboundIngestConfig';
import { parseInboundWorkNeedGateConfig } from './inboundWorkNeedGateConfigParse';
import { projectSearchQualifierOf } from '../projectSearchQualifierOf';
import type { InboundCounterpartyKeyRules } from '../../entities/inboundMessage/InboundCounterpartyKeyRules';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requiredString = (
  record: Record<string, unknown>,
  key: string,
  path: string,
): string => {
  const value = record[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${path}.${key} must be a non-empty string`);
  }
  return value;
};

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const stringArray = (
  record: Record<string, unknown>,
  key: string,
  path: string,
): string[] => {
  const value = record[key];
  const strings: string[] = [];
  if (!isUnknownArray(value)) {
    throw new Error(`${path}.${key} must be an array of non-empty strings`);
  }
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error(`${path}.${key} must be an array of non-empty strings`);
    }
    strings.push(item);
  }
  return strings;
};

const newTaskLabelRulesOf = (
  record: Record<string, unknown>,
  path: string,
): InboundNewTaskLabelRule[] => {
  const value = record.newTaskLabelRules;
  if (value === undefined) return [];
  if (!isUnknownArray(value)) {
    throw new Error(`${path}.newTaskLabelRules must be an array of objects`);
  }
  return value.map((rule) => {
    if (!isRecord(rule)) {
      throw new Error(`${path}.newTaskLabelRules must be an array of objects`);
    }
    const titleIncludesAny = stringArray(
      rule,
      'titleIncludesAny',
      `${path}.newTaskLabelRules`,
    );
    if (titleIncludesAny.length === 0) {
      throw new Error(
        `${path}.newTaskLabelRules.titleIncludesAny must be a non-empty array of non-empty strings`,
      );
    }
    return {
      titleIncludesAny,
      labelNames: stringArray(rule, 'labelNames', `${path}.newTaskLabelRules`),
    };
  });
};

const projectOf = (raw: unknown, path: string): InboundIngestProjectConfig => {
  if (!isRecord(raw)) throw new Error(`${path} must be an object`);
  const taskRepository = requiredString(raw, 'taskRepository', path);
  if (!/^[^/\s]+\/[^/\s]+$/.test(taskRepository)) {
    throw new Error(`${path}.taskRepository must be owner/repo`);
  }
  const projectUrl = requiredString(raw, 'projectUrl', path);
  try {
    projectSearchQualifierOf(projectUrl);
  } catch {
    throw new Error(`${path}.projectUrl must be a GitHub Project URL`);
  }
  const rate = raw.maxNewTasksPer10Minutes;
  if (
    rate !== undefined &&
    (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate <= 0)
  ) {
    throw new Error(
      `${path}.maxNewTasksPer10Minutes must be a positive safe integer`,
    );
  }
  return {
    projectCode: requiredString(raw, 'projectCode', path),
    taskRepository,
    projectUrl,
    criteriaFilePath: requiredString(raw, 'criteriaFilePath', path),
    skipLabelIds: stringArray(raw, 'skipLabelIds', path),
    newTaskLabelNames: stringArray(raw, 'newTaskLabelNames', path),
    newTaskLabelRules: newTaskLabelRulesOf(raw, path),
    maxNewTasksPer10Minutes: rate === undefined ? 5 : rate,
  };
};

const regexSource = (
  record: Record<string, unknown>,
  key: string,
  path: string,
  flags = '',
): RegExp | null => {
  const value = record[key];
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`${path}.${key} must be a valid regular expression`);
  try {
    return new RegExp(value, flags);
  } catch {
    throw new Error(`${path}.${key} must be a valid regular expression`);
  }
};

const regexArray = (
  record: Record<string, unknown>,
  key: string,
  path: string,
): RegExp[] => {
  const value = record[key];
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new Error(
      `${path}.${key} must be an array of valid regular expressions`,
    );
  return value.map((item) => {
    if (typeof item !== 'string' || item.trim() === '')
      throw new Error(
        `${path}.${key} must be an array of valid regular expressions`,
      );
    try {
      return new RegExp(item);
    } catch {
      throw new Error(`${path}.${key} must be a valid regular expression`);
    }
  });
};

const counterpartyKeyRulesOf = (
  value: unknown,
): InboundCounterpartyKeyRules => {
  if (value === undefined) {
    return {
      serviceDomains: [],
      notificationPlatformDomains: [],
      portalRelayDomains: [],
      dealNumberSubjectPatterns: [],
      dealNumberTextPattern: null,
      dealCodePattern: null,
      platformRoomNoticeSubjectPattern: null,
      platformRoomIdTextPattern: null,
      platformRoomIdBodyPattern: null,
    };
  }
  const path = 'inboundMessageIngest.counterpartyKeyRules';
  if (!isRecord(value)) throw new Error(`${path} must be an object`);
  return {
    serviceDomains:
      value.serviceDomains === undefined
        ? []
        : stringArray(value, 'serviceDomains', path),
    notificationPlatformDomains:
      value.notificationPlatformDomains === undefined
        ? []
        : stringArray(value, 'notificationPlatformDomains', path),
    portalRelayDomains:
      value.portalRelayDomains === undefined
        ? []
        : stringArray(value, 'portalRelayDomains', path),
    dealNumberSubjectPatterns: regexArray(
      value,
      'dealNumberSubjectPatterns',
      path,
    ),
    dealNumberTextPattern: regexSource(
      value,
      'dealNumberTextPattern',
      path,
      'g',
    ),
    dealCodePattern: regexSource(value, 'dealCodePattern', path),
    platformRoomNoticeSubjectPattern: regexSource(
      value,
      'platformRoomNoticeSubjectPattern',
      path,
    ),
    platformRoomIdBodyPattern: regexSource(
      value,
      'platformRoomIdBodyPattern',
      path,
    ),
    platformRoomIdTextPattern: regexSource(
      value,
      'platformRoomIdTextPattern',
      path,
      'g',
    ),
  };
};

export const parseInboundIngestConfig = (raw: unknown): InboundIngestConfig => {
  if (!isRecord(raw)) throw new Error('inboundMessageIngest must be an object');
  const triage = raw.triage;
  if (!isRecord(triage)) {
    throw new Error('inboundMessageIngest.triage must be an object');
  }
  const projects = raw.projects;
  if (!Array.isArray(projects) || projects.length === 0) {
    throw new Error('inboundMessageIngest.projects must be a non-empty array');
  }
  const projectCodes = new Set<string>();
  const parsedProjects = projects.map((project, index) => {
    const parsed = projectOf(
      project,
      `inboundMessageIngest.projects[${index}]`,
    );
    if (projectCodes.has(parsed.projectCode)) {
      throw new Error(`duplicate projectCode: ${parsed.projectCode}`);
    }
    projectCodes.add(parsed.projectCode);
    return parsed;
  });
  const workNeedGate = parseInboundWorkNeedGateConfig(raw.workNeedGate);
  return {
    stateFilePath: requiredString(raw, 'stateFilePath', 'inboundMessageIngest'),
    triageModel: requiredString(triage, 'model', 'inboundMessageIngest.triage'),
    projects: parsedProjects,
    counterpartyKeyRules: counterpartyKeyRulesOf(raw.counterpartyKeyRules),
    ...(workNeedGate === null ? {} : { workNeedGate }),
  };
};
