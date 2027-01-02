import * as fs from 'fs';
import * as path from 'path';

type AppliedSequenceByClientId = Record<string, number>;

const recordFilePath = (consoleDataOutputDir: string, pjcode: string): string =>
  path.join(consoleDataOutputDir, pjcode, 'project-settings-save-order.json');

const isAppliedSequenceByClientId = (
  value: unknown,
): value is AppliedSequenceByClientId =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (sequence) =>
      typeof sequence === 'number' &&
      Number.isSafeInteger(sequence) &&
      sequence >= 0,
  );

const readRecord = (
  consoleDataOutputDir: string,
  pjcode: string,
): AppliedSequenceByClientId => {
  const file = recordFilePath(consoleDataOutputDir, pjcode);
  if (!fs.existsSync(file)) {
    return {};
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isAppliedSequenceByClientId(parsed)) {
    throw new Error(`invalid project settings save order record: ${file}`);
  }
  return parsed;
};

export const readAppliedProjectSettingsSequence = (
  consoleDataOutputDir: string,
  pjcode: string,
  clientId: string,
): number | undefined => {
  const record = readRecord(consoleDataOutputDir, pjcode);
  return Object.hasOwn(record, clientId) ? record[clientId] : undefined;
};

export const writeAppliedProjectSettingsSequence = (
  consoleDataOutputDir: string,
  pjcode: string,
  clientId: string,
  sequence: number,
): void => {
  const file = recordFilePath(consoleDataOutputDir, pjcode);
  const next: AppliedSequenceByClientId = {
    ...readRecord(consoleDataOutputDir, pjcode),
    [clientId]: sequence,
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporaryFile = `${file}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(next));
  fs.renameSync(temporaryFile, file);
};
