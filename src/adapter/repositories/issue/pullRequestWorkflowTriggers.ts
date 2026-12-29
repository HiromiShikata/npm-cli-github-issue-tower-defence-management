import YAML from 'yaml';

const pullRequestTriggerNames = new Set([
  'pull_request',
  'pull_request_target',
]);
const defaultPullRequestTypes = new Set(['opened', 'synchronize', 'reopened']);

type WorkflowPattern = {
  isNegative: boolean;
  expression: RegExp;
};

const escapeRegularExpressionCharacter = (character: string): string =>
  /[\\^$.*+?()[\]{}|]/.test(character) ? `\\${character}` : character;

const globPatternToRegularExpression = (pattern: string): RegExp | null => {
  if (pattern.startsWith('./')) return /^(?!)$/;
  let expression = '^';
  let lastAtom: string | null = null;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        while (pattern[index + 1] === '*') index += 1;
        if (pattern[index + 1] === '/') {
          expression += '(?:.*/)?';
          index += 1;
        } else {
          expression += '.*';
        }
      } else {
        expression += '[^/]*';
      }
      lastAtom = null;
      continue;
    }
    if (character === '?' || character === '+') {
      if (lastAtom === null) return null;
      expression = expression.slice(0, -lastAtom.length);
      expression += `(?:${lastAtom})${character}`;
      lastAtom = null;
      continue;
    }
    if (character === '[') {
      const closingBracket = pattern.indexOf(']', index + 1);
      if (closingBracket === -1) return null;
      const characterClass = pattern.slice(index + 1, closingBracket);
      if (characterClass.length === 0 || characterClass.includes('/')) {
        return null;
      }
      lastAtom = `[${characterClass}]`;
      expression += lastAtom;
      index = closingBracket;
      continue;
    }
    lastAtom = escapeRegularExpressionCharacter(character);
    expression += lastAtom;
  }
  expression += '$';
  try {
    return new RegExp(expression);
  } catch {
    return null;
  }
};

const compilePatterns = (patterns: unknown): WorkflowPattern[] | null => {
  if (
    !Array.isArray(patterns) ||
    !patterns.every((pattern) => typeof pattern === 'string')
  ) {
    return null;
  }
  const compiledPatterns: WorkflowPattern[] = [];
  for (const pattern of patterns) {
    const isNegative = pattern.startsWith('!');
    const expression = globPatternToRegularExpression(
      isNegative ? pattern.slice(1) : pattern,
    );
    if (expression === null) throw new Error('invalid workflow pattern');
    compiledPatterns.push({ isNegative, expression });
  }
  return compiledPatterns;
};

const matchesPatterns = (
  value: string,
  patterns: WorkflowPattern[],
): boolean => {
  let matched = false;
  for (const pattern of patterns) {
    if (!pattern.expression.test(value)) continue;
    matched = !pattern.isNegative;
  }
  return matched;
};

const matchesBranchFilter = (
  baseBranch: string,
  trigger: Record<string, unknown>,
): boolean => {
  const branches = trigger.branches;
  const branchesIgnore = trigger['branches-ignore'];
  if (branches !== undefined && branchesIgnore !== undefined)
    throw new Error('both branch filters');
  if (branches !== undefined) {
    const patterns = compilePatterns(branches);
    if (patterns === null) throw new Error('invalid branches filter');
    if (!matchesPatterns(baseBranch, patterns)) return false;
  }
  if (branchesIgnore !== undefined) {
    const patterns = compilePatterns(branchesIgnore);
    if (patterns === null) throw new Error('invalid branches-ignore filter');
    if (matchesPatterns(baseBranch, patterns)) return false;
  }
  return true;
};

const matchesPathFilter = (
  changedFiles: readonly string[],
  trigger: Record<string, unknown>,
): boolean => {
  const paths = trigger.paths;
  const pathsIgnore = trigger['paths-ignore'];
  if (paths !== undefined && pathsIgnore !== undefined)
    throw new Error('both path filters');
  if (paths !== undefined) {
    const patterns = compilePatterns(paths);
    if (patterns === null) throw new Error('invalid paths filter');
    return changedFiles.some((file) => matchesPatterns(file, patterns));
  }
  if (pathsIgnore !== undefined) {
    const patterns = compilePatterns(pathsIgnore);
    if (patterns === null) throw new Error('invalid paths-ignore filter');
    return changedFiles.some((file) => !matchesPatterns(file, patterns));
  }
  return true;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isPullRequestTargetWorkflow = (workflowYaml: string): boolean => {
  try {
    const workflowDocument: unknown = YAML.parse(workflowYaml);
    if (!isRecord(workflowDocument)) return false;
    const trigger = workflowDocument.on;
    if (trigger === 'pull_request_target') return true;
    if (Array.isArray(trigger)) {
      return trigger.includes('pull_request_target');
    }
    return isRecord(trigger) && Object.hasOwn(trigger, 'pull_request_target');
  } catch {
    return false;
  }
};

export const isPullRequestWorkflowTriggered = (
  workflowYaml: string,
  input: { baseBranch: string; changedFiles: readonly string[] | null },
): boolean => {
  let workflowDocument: unknown;
  try {
    workflowDocument = YAML.parse(workflowYaml);
  } catch {
    return true;
  }
  if (!isRecord(workflowDocument) || !Object.hasOwn(workflowDocument, 'on')) {
    return true;
  }
  const trigger = workflowDocument.on;
  let triggerConfigurations: unknown[];
  if (typeof trigger === 'string') {
    if (!pullRequestTriggerNames.has(trigger)) return false;
    triggerConfigurations = [{}];
  } else if (Array.isArray(trigger)) {
    if (!trigger.every((name) => typeof name === 'string')) return true;
    if (!trigger.some((name) => pullRequestTriggerNames.has(name)))
      return false;
    triggerConfigurations = [{}];
  } else if (isRecord(trigger)) {
    triggerConfigurations = [...pullRequestTriggerNames]
      .filter((name) => Object.hasOwn(trigger, name))
      .map((name) => trigger[name] ?? {});
    if (triggerConfigurations.length === 0) return false;
  } else {
    return true;
  }
  return triggerConfigurations.some((triggerConfiguration) => {
    if (!isRecord(triggerConfiguration)) return true;
    try {
      if (!matchesBranchFilter(input.baseBranch, triggerConfiguration))
        return false;
      const types = triggerConfiguration.types;
      if (types !== undefined) {
        if (
          !Array.isArray(types) ||
          !types.every((type) => typeof type === 'string')
        )
          return true;
        if (!types.some((type) => defaultPullRequestTypes.has(type)))
          return false;
      }
      if (input.changedFiles === null) return true;
      return matchesPathFilter(input.changedFiles, triggerConfiguration);
    } catch {
      return true;
    }
  });
};
