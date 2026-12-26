import fs from 'node:fs';
import path from 'node:path';
import {
  buildInboundWorkNeedGateDuties,
  type InboundWorkNeedGateDutySource,
} from '../../domain/services/inboundMessage/inboundWorkNeedGate';

export const readInboundWorkNeedGateDutiesText = (
  skillsDirectoryPath: string,
): string => {
  const sources: InboundWorkNeedGateDutySource[] = [];
  for (const entry of fs.readdirSync(skillsDirectoryPath, {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    const skillPath = path.join(skillsDirectoryPath, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillPath)) continue;
    const descriptionLine = fs
      .readFileSync(skillPath, 'utf8')
      .split(/\r?\n/)
      .find((line) => line.startsWith('description:'));
    if (descriptionLine === undefined) continue;
    const description = descriptionLine.slice('description:'.length).trim();
    if (description === '') continue;
    sources.push({ name: entry.name, description });
  }
  sources.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  return buildInboundWorkNeedGateDuties(sources);
};
