import fs from 'fs';
import os from 'os';
import path from 'path';
import { readInboundOperationsConfig } from './inboundOperations';

const writeConfig = (ownerReplyLines: string): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'inbound-owner-reply-config-'),
  );
  const criteriaFilePath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFilePath, 'criteria placeholder');
  const configFilePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configFilePath,
    `inboundMessageIngest:
  stateFilePath: '${path.join(directory, 'processed.json')}'
  stateDirectoryPath: '${directory}'
  triage:
    model: claude-haiku-5-5
  opusCheck:
    model: claude-opus-5-5
    rulesFilePath: '${criteriaFilePath}'
  slack: null
  projects:
    - projectCode: example
      projectUrl: https://github.com/orgs/example/projects/1
      taskRepository: example-org/example-tasks
      criteriaFilePath: '${criteriaFilePath}'
      skipLabelIds: []
      newTaskLabelNames: [inbound-message]
${ownerReplyLines}`,
  );
  return configFilePath;
};

const ownerSenderLine = '  ownerSenderIds: [users/EXAMPLE_OWNER_ID]\n';
const bodyNoteLines = `  ownerReplyTask:
    bodyNote: Example note line
`;
const dueTemplateLines = `  interimReply:
    dueCommentTemplate: Example due at {dueAtIso}
`;

describe('readInboundOperationsConfig owner reply gating', () => {
  it.each([
    [
      'both wording values set',
      ownerSenderLine + bodyNoteLines + dueTemplateLines,
      ['users/EXAMPLE_OWNER_ID'],
    ],
    ['only the note set', ownerSenderLine + bodyNoteLines, []],
    ['only the due template set', ownerSenderLine + dueTemplateLines, []],
    ['neither wording value set', ownerSenderLine, []],
  ])('owner sender ids are active only when %s', (_label, lines, expected) => {
    const config = readInboundOperationsConfig(writeConfig(lines));
    expect(config.ownerSenderIds).toEqual(expected);
  });

  it('keeps the timer live flag off unless interimReply.live is true', () => {
    expect(
      readInboundOperationsConfig(writeConfig(dueTemplateLines))
        .interimReplyLive,
    ).toBe(false);
    expect(
      readInboundOperationsConfig(
        writeConfig(dueTemplateLines + '    live: true\n'),
      ).interimReplyLive,
    ).toBe(true);
  });
});
