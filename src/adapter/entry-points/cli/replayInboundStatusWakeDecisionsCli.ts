import * as fs from 'fs';
import {
  DEFAULT_INBOUND_STATUS_WAKE_TARGET_STATUS_NAMES,
  replayInboundStatusWakeDecisionLines,
} from './replayInboundStatusWakeDecisions';

const listArgumentOf = (argv: readonly string[], name: string): string[] => {
  const index = argv.indexOf(`--${name}`);
  if (index < 0 || argv[index + 1] === undefined) return [];
  return argv[index + 1]
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');
};

const argv = process.argv.slice(2);
const inputPath = argv[argv.indexOf('--input') + 1];
const text =
  argv.includes('--input') && inputPath !== undefined
    ? fs.readFileSync(inputPath, 'utf8')
    : fs.readFileSync(0, 'utf8');
const lines = replayInboundStatusWakeDecisionLines(text, {
  ownerSenderIds: listArgumentOf(argv, 'ownerSenderIds'),
  ownMailboxDomains: listArgumentOf(argv, 'ownMailboxDomains'),
  targetStatusNames: DEFAULT_INBOUND_STATUS_WAKE_TARGET_STATUS_NAMES,
});
process.stdout.write(lines.length === 0 ? '' : `${lines.join('\n')}\n`);
