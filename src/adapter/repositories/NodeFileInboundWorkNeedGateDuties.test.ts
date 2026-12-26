import fs from 'fs';
import os from 'os';
import path from 'path';
import { readInboundWorkNeedGateDutiesText } from './NodeFileInboundWorkNeedGateDuties';

describe('readInboundWorkNeedGateDutiesText', () => {
  it('reads immediate skill descriptions, skips incomplete entries, and sorts names', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-work-need-gate-skills-'),
    );
    try {
      fs.mkdirSync(path.join(directory, 'z-skill'));
      fs.writeFileSync(
        path.join(directory, 'z-skill', 'SKILL.md'),
        '---\ndescription:  Z description  \n---\n',
      );
      fs.mkdirSync(path.join(directory, 'a-skill'));
      fs.writeFileSync(
        path.join(directory, 'a-skill', 'SKILL.md'),
        '---\ntitle: no description\ndescription: A description\n---\n',
      );
      fs.mkdirSync(path.join(directory, 'no-description'));
      fs.writeFileSync(
        path.join(directory, 'no-description', 'SKILL.md'),
        '---\ntitle: no description\n---\n',
      );
      fs.mkdirSync(path.join(directory, 'no-file'));
      fs.writeFileSync(path.join(directory, 'root.txt'), 'description: root');
      fs.mkdirSync(
        path.join(directory, 'suspicious-access-notification-triage'),
      );
      fs.writeFileSync(
        path.join(
          directory,
          'suspicious-access-notification-triage',
          'SKILL.md',
        ),
        'description: excluded description',
      );

      expect(readInboundWorkNeedGateDutiesText(directory)).toBe(
        'a-skill: A description\nsuspicious-access-notification-triage: excluded description\nz-skill: Z description',
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
